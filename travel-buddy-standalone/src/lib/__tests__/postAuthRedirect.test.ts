/**
 * postAuthRedirect — a signed-out person who opened an invite link is sent
 * back to it after signing in, and nothing else can be smuggled in as a path.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  REDIRECT_TTL_MS,
  beginSignInRoute,
  hasPendingLinkLogin,
  routeSignedInViewer,
  clearPostAuthRedirect,
  getPostAuthRedirect,
  isSafeInAppPath,
  postAuthDestination,
  setPostAuthRedirect,
} from '../postAuthRedirect.ts';

describe('postAuthRedirect', () => {
  beforeEach(() => clearPostAuthRedirect());

  it('goes to the tabs when nothing is remembered', () => {
    assert.equal(postAuthDestination(), '/(tabs)');
  });

  it('returns to the invite until the invite screen clears it', () => {
    setPostAuthRedirect('/invite/tok123', 1_000);
    assert.equal(postAuthDestination(2_000), '/invite/tok123');
    assert.equal(postAuthDestination(3_000), '/invite/tok123', 'reading twice is safe');
    clearPostAuthRedirect();
    assert.equal(postAuthDestination(4_000), '/(tabs)');
  });

  it('resumes the post once if the home screen takes over during sign-in', async () => {
    const paths: string[] = [];
    setPostAuthRedirect('/post/example');
    assert.equal(hasPendingLinkLogin(), false);
    const finish = beginSignInRoute();
    assert.equal(hasPendingLinkLogin(), true);
    const unmount = routeSignedInViewer('me', value => paths.push(value));
    unmount?.();
    routeSignedInViewer('me', value => paths.push(value));
    finish({ userId: 'me', onboarding: false });
    await Promise.resolve();
    assert.deepEqual(paths, ['/post/example']);
    assert.equal(hasPendingLinkLogin(), false);
  });

  it('waits across a remount and ignores an older attempt even if it finishes last', async () => {
    const paths: string[] = [];
    const stale = beginSignInRoute();
    const finish = beginSignInRoute();
    const unmount = routeSignedInViewer('current', path => paths.push(path));
    unmount?.();
    routeSignedInViewer('current', path => paths.push(path));
    finish({ userId: 'current', onboarding: true });
    stale({ userId: 'prior', onboarding: false });
    await Promise.resolve();
    assert.deepEqual(paths, ['/(auth)/onboarding']);
  });

  it('discards a completed login on sign-out before its redirect runs', async () => {
    const paths: string[] = [];
    const finish = beginSignInRoute();
    routeSignedInViewer('previous', path => paths.push(path));
    finish({ userId: 'previous', onboarding: true });
    clearPostAuthRedirect();
    await Promise.resolve();
    assert.deepEqual(paths, []);
  });

  it('routes a restored viewer normally when a different login was cancelled', async () => {
    const paths: string[] = [];
    const finish = beginSignInRoute();
    routeSignedInViewer('restored', path => paths.push(path));
    finish(null);
    await Promise.resolve();
    assert.deepEqual(paths, ['/(tabs)']);
  });

  it('forgets a stale path', () => {
    setPostAuthRedirect('/invite/tok123', 0);
    assert.equal(getPostAuthRedirect(REDIRECT_TTL_MS + 1), null);
    assert.equal(getPostAuthRedirect(0), null, 'and stays forgotten');
  });

  it('accepts only a single-slash in-app path', () => {
    for (const bad of ['https://evil.example', '//evil.example', 'invite/x', '/a b', '/a\\b', '', null, 42]) {
      assert.equal(isSafeInAppPath(bad), false, String(bad));
    }
    setPostAuthRedirect('//evil.example');
    assert.equal(getPostAuthRedirect(), null);
    assert.equal(isSafeInAppPath('/invite/abc'), true);
  });
});
