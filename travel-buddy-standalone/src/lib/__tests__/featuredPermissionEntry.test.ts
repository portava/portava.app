/**
 * featuredEntryRoute — a Featured permission tap opens the Activity Center with
 * one opaque identifier. Ordinary post links and look-alikes are not touched.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { featuredEntryRoute } from '../featuredPermissionEntry.ts';

const EVENT = 'featured.permission_request';

describe('featuredEntryRoute', () => {
  it('names the exact notice and nothing else', () => {
    assert.equal(
      featuredEntryRoute({ eventType: EVENT, id: 'n1', actionUrl: '/post/p1?featured_permission=1' }),
      '/notifications?featuredRequest=n1');
    assert.equal(
      featuredEntryRoute({ eventType: EVENT, notificationId: 'n2', actionUrl: '/post/p1?featured_permission=1' }),
      '/notifications?featuredRequest=n2');
  });
  it('falls back to the post only when no notice id exists, and the screen must then find exactly one', () => {
    assert.equal(featuredEntryRoute({ actionUrl: '/post/p1?featured_permission=1' }), '/notifications?featuredPost=p1');
    assert.equal(featuredEntryRoute({ eventType: EVENT, actionUrl: '/post/p9' }), '/notifications?featuredPost=p9');
  });
  it('never puts post text, category or user details in the URL', () => {
    const url = featuredEntryRoute({ eventType: EVENT, id: 'n1', actionUrl: '/post/p1?featured_permission=1', title: 'Secret', category: 'food', userId: 'u' } as never)!;
    assert.equal(url.includes('Secret') || url.includes('food') || url.includes('=u'), false);
  });
  it('leaves ordinary post links and other notices alone', () => {
    for (const source of [
      { eventType: 'comment', id: 'n', actionUrl: '/post/p1' },
      { eventType: 'featured.permission_accepted', id: 'n', actionUrl: '/post/p1' },
      { actionUrl: '/post/p1?featured_permission=0' },
      { actionUrl: '/post/p1?featured_permission=1&x=1' },
      { actionUrl: '/post/p1/extra?featured_permission=1' },
      null, undefined, {},
    ]) assert.equal(featuredEntryRoute(source as never), null);
  });
  it('refuses malformed identifiers and does not fall through', () => {
    assert.equal(featuredEntryRoute({ eventType: EVENT, id: 'a/b', actionUrl: '/post/p1?featured_permission=1' }), '/notifications?featuredPost=p1');
    assert.equal(featuredEntryRoute({ eventType: EVENT, id: 'a/b' }), null);
    assert.equal(featuredEntryRoute({ eventType: EVENT, id: 'n', actionUrl: { x: 1 } }), null);
    assert.equal(featuredEntryRoute({ eventType: EVENT, actionUrl: '/post/../x' }), null);
  });
});
