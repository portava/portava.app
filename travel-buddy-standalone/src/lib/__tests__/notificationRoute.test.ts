/**
 * normalizeNotificationRoute — a stored notification URL that names no screen
 * is mapped to the screen that shows that thing; everything else is untouched.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNotificationRoute } from '../notificationRoute.ts';

describe('normalizeNotificationRoute', () => {
  it('maps the Find Your Circle shape to circle-presence with both params', () => {
    assert.equal(
      normalizeNotificationRoute('/circle/trip/0b6f3c1e-1111-4222-8333-944445555666'),
      '/circle-presence?contextType=trip&contextId=0b6f3c1e-1111-4222-8333-944445555666',
    );
    assert.equal(
      normalizeNotificationRoute('/circle/event/abc'),
      '/circle-presence?contextType=event&contextId=abc',
    );
  });

  it('maps a layover session API path to the layover dashboard', () => {
    assert.equal(normalizeNotificationRoute('/airport/sessions/s-1'), '/layover/s-1');
  });

  it('maps the Compass route-plan path to the route screen', () => {
    assert.equal(normalizeNotificationRoute('/route-plan/p-9'), '/route/p-9');
  });

  it('opens the payments themselves for a payment that outlived its trip, and nothing but that', () => {
    assert.equal(normalizeNotificationRoute('/trip/0b6f3c1e-1111-4222-8333-944445555666?show=payments'), '/trip-payments/0b6f3c1e-1111-4222-8333-944445555666');
    for (const u of ['/trip/t-1', '/trip/t-1?show=plan', '/trip/t-1?show=payments&x=1', '/trip/edit/t-1?show=payments']) assert.equal(normalizeNotificationRoute(u), u);
  });

  it('sends an old mention row with no post to Pulse instead of a missing /feed', () => {
    assert.equal(normalizeNotificationRoute('/feed'), '/(tabs)');
  });

  it('leaves real screens alone', () => {
    for (const u of ['/post/1', '/layover/2', '/circle', '/circle-presence?contextType=trip&contextId=3', '/u/abc', '/follow-requests',
      // The personal notices of Compass.
      '/(tabs)/discovery?compassPlaceId=1', '/gems/1', '/map?entry=compass', '/trending?destination=S%C3%A3o%20Paulo', '/(rent-a-buddy)/buddy/1', '/event/1']) {
      assert.equal(normalizeNotificationRoute(u), u);
    }
  });

  it('opens handoff and appointment notices on the booking detail screen', () => {
    for (const shape of ['booking', 'bookings']) {
      assert.equal(normalizeNotificationRoute(`/rent-a-buddy/${shape}/booking-42`), '/(rent-a-buddy)/booking/booking-42');
    }
  });

  it('does not open an external destination or ambiguous path from a notice', () => {
    for (const url of ['https://example.invalid', '//example.invalid', '/\\example.invalid', 'file:///test', '/%2fexample.invalid', '/a/../b', '/b\nc']) {
      assert.equal(normalizeNotificationRoute(url), null);
    }
  });

  it('does not open placeholder IDs left by an incomplete notification template', () => {
    for (const root of ['trip', 'post', 'posts', 'messages', 'event', 'route-plan', 'airport/sessions', 'layover',
      'rent-a-buddy/bookings', '(rent-a-buddy)/booking', '(rent-a-buddy)/buddy', 'circle/event']) {
      for (const id of ['undefined', 'null']) {
        assert.equal(normalizeNotificationRoute(`/${root}/${id}?source=notice`), null, root);
      }
    }
    assert.equal(normalizeNotificationRoute('/(tabs)/discovery?compassPlaceId=undefined'), null);
    assert.equal(normalizeNotificationRoute('/trip/undefined?show=payments'), null);
    assert.equal(normalizeNotificationRoute('/trip/non-null'), '/trip/non-null');
    assert.equal(normalizeNotificationRoute('/u/null'), '/u/null');
    assert.equal(normalizeNotificationRoute('/passport/undefined'), '/passport/undefined');
    assert.equal(normalizeNotificationRoute('/messages'), '/messages');
  });

  it('answers null for no URL', () => {
    assert.equal(normalizeNotificationRoute(undefined), null);
    assert.equal(normalizeNotificationRoute(null), null);
    assert.equal(normalizeNotificationRoute('  '), null);
  });
});
