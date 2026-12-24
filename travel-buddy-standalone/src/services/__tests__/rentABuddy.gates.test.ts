/**
 * Rent a Buddy — a refused gate is its own state (testing mode, lane tm-rab).
 *
 * The rule: when a Rent-a-Buddy gate refuses, the app says exactly WHICH gate
 * refused and WHAT unblocks it — never an empty list, never a generic error.
 * `describeGateRefusal` is the one place a server refusal becomes that
 * sentence. These cases pin:
 *
 *   G1  `feature_disabled` is three gates. The server names the kill switch in
 *       `gate`; each switch is reported by its own name, and a bare
 *       `feature_disabled` is the master switch (its only other source).
 *   G2  every gate the booking path can refuse with maps to a named gate with
 *       an unblock sentence (the KYC readiness gate, global pause, rollout,
 *       beta, launch controls, user limits, MVP flags).
 *   G3  ordinary failures are NOT gates — a conflict, a DB error or an HTTP
 *       status must keep an error-with-retry, not be dressed up as a gate.
 *   G4  the actionable gate (`verification_required`) carries the same route
 *       the checkout door already uses.
 *
 *   G6  what a traveller reads first names no switch, table or admin page.
 *
 * Run: pnpm --dir travel-buddy-standalone test
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeGateRefusal, isGateRefusal, masterSwitchOffRefusal } from '../rentABuddyGates.ts';
import { bookingRefusalAction } from '../rentABuddyBookingErrors.ts';

describe('G1 feature_disabled is three gates, each named', () => {
  it('bare feature_disabled is the master switch', () => {
    const g = describeGateRefusal('feature_disabled');
    assert.ok(g);
    assert.equal(g.gate, 'rent_buddy_enabled');
    assert.match(g.unblock, /rent_buddy_enabled/);
  });

  it('feature_disabled + gate rent_buddy_enabled is the master switch', () => {
    assert.equal(describeGateRefusal('feature_disabled', 'rent_buddy_enabled')?.gate, 'rent_buddy_enabled');
  });

  for (const ks of ['disable_rab_bookings', 'disable_rent_buddy_booking']) {
    it(`feature_disabled + gate ${ks} names ${ks} and how to release it`, () => {
      const g = describeGateRefusal('feature_disabled', ks);
      assert.ok(g);
      assert.equal(g.gate, ks);
      assert.match(g.body, new RegExp(ks));
      assert.match(g.unblock, new RegExp(`${ks} off`));
      assert.match(g.body, /keep working/, 'a kill switch stops NEW bookings only');
    });
  }

  it('the layout state is the master switch', () => {
    assert.equal(masterSwitchOffRefusal().gate, 'rent_buddy_enabled');
  });
});

describe('G2 every booking-path gate is named with an unblock', () => {
  const expectations: Array<[string, RegExp]> = [
    ['verification_unavailable', /identity-verification readiness/],
    ['globally_paused', /rent_buddy_global_controls\.all_bookings_paused/],
    ['city_not_available', /rent_buddy_city_rollouts/],
    ['city_not_launched', /rent_buddy_city_rollouts/],
    ['waitlist_only', /waitlist only/],
    ['not_open_for_bookings', /buddy_applications_open/],
    ['internal_testing', /internal_testing/],
    ['city_paused', /paused/],
    ['city_beta_access_required', /^rent_buddy_beta_access$/],
    ['beta_access_required', /RENT_BUDDY_BETA_ONLY_MODE/],
    ['admin_only', /RENT_BUDDY_ADMIN_ONLY_MODE/],
    ['location_unavailable', /^rent_buddy_launch_controls$/],
    ['restrictions_unavailable', /unreadable/],
    ['access_limited', /^rent_buddy_user_limits$/],
    ['offers_unavailable', /RENT_BUDDY_OFFERS_ENABLED/],
    ['packages_unavailable', /RENT_BUDDY_PACKAGES_ENABLED/],
    ['applications_paused', /applications_paused/],
  ];
  for (const [code, gate] of expectations) {
    it(`${code} → ${gate}`, () => {
      const g = describeGateRefusal(code);
      assert.ok(g, code);
      assert.match(g.gate, gate);
      assert.ok(g.title.length > 0 && g.body.length > 0 && g.unblock.length > 0);
      assert.equal(isGateRefusal(code), true);
      // A raw code is never the whole sentence.
      assert.notEqual(g.body.trim(), code);
    });
  }
});

describe('G3 ordinary failures are not gates', () => {
  for (const code of ['invalid_transition', 'db_error', 'not_found', 'forbidden', 'HTTP 500', 'network_error', '', null, undefined]) {
    it(`${String(code)} is not a gate`, () => {
      assert.equal(describeGateRefusal(code as string | null | undefined), null);
      assert.equal(isGateRefusal(code as string | null | undefined), false);
    });
  }
});

describe('G4 the actionable gate keeps the checkout door', () => {
  it('verification_required carries the same route as bookingRefusalAction', () => {
    const g = describeGateRefusal('verification_required');
    assert.ok(g?.action);
    assert.equal(g.action.route, bookingRefusalAction('verification_required')?.route);
  });
});

describe('G5 N-1 (2026-10-06): the identity gate offers no bypass', () => {
  it('verification_unavailable never names the retired override flag or tells anyone to turn something on', () => {
    const g = describeGateRefusal('verification_unavailable');
    assert.ok(g);
    const text = `${g.gate} ${g.title} ${g.body} ${g.unblock}`;
    assert.doesNotMatch(text, /rent_buddy_allow_bookings_without_kyc/, 'the override is retired (migration 3932)');
    assert.doesNotMatch(text, /turns? .* on|for testing/i, 'no copy may suggest switching verification off');
    assert.match(g.body, /no override/, 'it says plainly that there is no override');
    assert.match(g.unblock, /live key/, 'what unblocks it is a real provider');
  });
});

describe('G6 plain words first', () => {
  const source = readFileSync(new URL('../rentABuddyGates.ts', import.meta.url), 'utf8');
  const codes = [...source.slice(source.indexOf('const BY_CODE')).matchAll(/^ {2}(\w+): \(/gm)].map(m => m[1]!);
  const refusals = [describeGateRefusal('feature_disabled'), describeGateRefusal('feature_disabled', 'disable_rab_bookings'), ...codes.map(code => describeGateRefusal(code))];

  it('every refusal has them', () => {
    assert.ok(codes.length > 20, 'not vacuous');
    for (const g of refusals) {
      assert.ok(g && g.plain.title && g.plain.body, g?.gate);
      const text = `${g.plain.title} ${g.plain.body}`;
      assert.doesNotMatch(text, /\w_\w|\badmins?\b|\bserver\b|\bflag|kill switch|rollout|launch control|\bMVP\b|deployment|database|→/i, text);
    }
  });

  it('a pause says that bookings one already has go on', () => {
    for (const g of [describeGateRefusal('feature_disabled', 'disable_rab_bookings'), describeGateRefusal('globally_paused'), describeGateRefusal('city_paused')]) assert.match(g!.plain.body, /already have keep working/);
  });
});
