import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserSessionStore } from '../browserSessionStore.ts';

describe('ephemeral browser session ownership', () => {
  it('opens one session with a trimmed source and retains its navigation callback', () => {
    const store = createBrowserSessionStore();
    let notifications = 0;
    let sourceCloses = 0;
    const beforeNavigate = () => { sourceCloses++; };
    store.subscribe(() => { notifications++; });
    assert.equal(store.getSnapshot(), null);
    assert.equal(store.isBlocked(), false);
    assert.equal(notifications, 0);

    assert.equal(store.open('https://example.com/guide', {
      source: { title: '  Lisbon trip  ', subtitle: '  Day 2  ' }, beforeNavigate,
    }), true);
    const session = store.getSnapshot();
    assert.ok(session);
    assert.deepEqual(session.source, { title: 'Lisbon trip', subtitle: 'Day 2' });
    assert.equal(session.beforeNavigate, beforeNavigate);
    assert.equal(session.url, 'https://example.com/guide');
    assert.equal(notifications, 1);
    assert.equal(sourceCloses, 0, 'opening a browser must leave its originating sheet mounted');
  });

  it('treats a double tap as the same session without replacing its source or notifying again', () => {
    const store = createBrowserSessionStore();
    let notifications = 0;
    const originalClose = () => {};
    const duplicateClose = () => {};
    store.subscribe(() => { notifications++; });
    store.open('https://example.com/guide', { source: { title: 'Original trip' }, beforeNavigate: originalClose });
    const original = store.getSnapshot();

    assert.equal(store.open('https://example.com/guide', {
      source: { title: 'Another source' }, beforeNavigate: duplicateClose,
    }), true);
    assert.equal(store.getSnapshot(), original, 'stable object identity keeps the live WebView mounted');
    assert.equal(store.getSnapshot()?.source.title, 'Original trip');
    assert.equal(store.getSnapshot()?.beforeNavigate, originalClose);
    assert.equal(notifications, 1);
  });

  it('refuses a second URL without discarding a live page or its form state', () => {
    const store = createBrowserSessionStore();
    let notifications = 0;
    store.subscribe(() => { notifications++; });
    store.open('https://example.com/booking', { source: { title: 'Trip A' } });
    const original = store.getSnapshot();

    assert.equal(store.open('https://other.example/guide', { source: { title: 'Trip B' } }), false);
    assert.equal(store.getSnapshot(), original);
    assert.equal(notifications, 1);
  });

  it('ignores stale close callbacks after another session has opened', () => {
    const store = createBrowserSessionStore();
    let notifications = 0;
    store.subscribe(() => { notifications++; });
    store.open('https://example.com/first');
    const first = store.getSnapshot();
    assert.ok(first);
    assert.equal(store.close(first.id), true);
    assert.equal(store.close(first.id), false);
    store.open('https://example.com/second');
    const second = store.getSnapshot();
    assert.ok(second);
    assert.notEqual(second.id, first.id);
    assert.equal(store.close(first.id), false);
    assert.equal(store.getSnapshot(), second);
    assert.equal(notifications, 3, 'stale and duplicate closes do not notify subscribers');
    assert.equal(store.close(second.id), true);
    assert.equal(store.getSnapshot(), null);
    assert.equal(notifications, 4);
  });

  it('keeps nested urgent blockers active until every owner releases exactly once', () => {
    const store = createBrowserSessionStore();
    let notifications = 0;
    store.subscribe(() => { notifications++; });
    store.open('https://example.com/live');
    const oldId = store.getSnapshot()?.id;
    const releaseCall = store.acquireBlock();
    const callGeneration = store.getGeneration();
    assert.ok(callGeneration > 0);
    assert.equal(store.getSnapshot(), null, 'an urgent surface immediately closes the browser');
    assert.equal(store.isBlocked(), true);
    const releaseSafetyPrompt = store.acquireBlock();
    assert.equal(store.getGeneration(), callGeneration + 1);
    assert.equal(notifications, 2, 'acquiring another blocker does not duplicate the close event');
    assert.equal(store.open('https://example.com/new'), false);

    releaseCall();
    releaseCall();
    assert.equal(store.isBlocked(), true, 'one owner cannot release another owner’s blocker');
    assert.equal(store.open('https://example.com/new'), false);
    releaseSafetyPrompt();
    releaseSafetyPrompt();
    assert.equal(store.getGeneration(), callGeneration + 1, 'releasing a blocker must not revive an older navigation generation');
    assert.equal(store.isBlocked(), false);
    assert.equal(store.getSnapshot(), null, 'finishing a call must not reopen a stale page');
    assert.equal(notifications, 2);
    assert.equal(store.open('https://example.com/new'), true);
    const newSession = store.getSnapshot();
    assert.ok(newSession);
    assert.notEqual(newSession.id, oldId);
    assert.equal(store.close(oldId), false);
    assert.equal(store.getSnapshot(), newSession);
    assert.equal(notifications, 3);
  });

  it('invalidates deferred ownership even after its browser has already closed', () => {
    const store = createBrowserSessionStore();
    let notifications = 0;
    store.subscribe(() => { notifications++; });
    store.open('https://example.com/guide');
    const initialGeneration = store.getGeneration();
    store.close();
    assert.equal(store.getGeneration(), initialGeneration, 'an ordinary browser dismissal permits its queued native destination');
    assert.equal(notifications, 2);

    store.invalidate();
    assert.equal(store.getGeneration(), initialGeneration + 1, 'account or route changes cancel work even without a visible browser');
    assert.equal(notifications, 2, 'invalidating an empty store does not create a phantom render');
    assert.equal(store.isBlocked(), false);
    assert.equal(store.open('https://example.com/new'), true);
    store.invalidate();
    assert.equal(store.getGeneration(), initialGeneration + 2);
    assert.equal(store.getSnapshot(), null);
    assert.equal(notifications, 4);
  });

  it('has an inert empty close/block lifecycle and stops notifying unsubscribed owners', () => {
    const store = createBrowserSessionStore();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => { notifications++; });
    assert.equal(store.close(), false);
    const release = store.acquireBlock();
    assert.equal(notifications, 0);
    release();
    store.open('https://example.com', { source: { title: '   ' } });
    assert.equal(store.getSnapshot()?.source.title, 'Rumazi');
    assert.equal(notifications, 1);
    unsubscribe();
    unsubscribe();
    store.close();
    store.open('https://example.com/next');
    assert.equal(notifications, 1);
  });
});
