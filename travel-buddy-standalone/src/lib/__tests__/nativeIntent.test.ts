import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redirectSystemPath } from '../../../app/+native-intent.ts';

test('a browser return never creates a second route or forwards the callback query', () => {
  for (const path of ['travelbuddy://auth/callback?code=fixture', 'travelbuddy:///auth/callback#error=cancel', 'exp://localhost/--/auth/callback']) {
    assert.equal(redirectSystemPath({ path, initial: false }), '');
    assert.equal(redirectSystemPath({ path, initial: true }), '/');
  }
});

test('recovery and ordinary links retain their original destination on warm and cold starts', () => {
  for (const path of ['travelbuddy://update-password?code=fixture', 'travelbuddy://auth/callback/extra', 'https://rumazi.com/auth/callback', 'travelbuddy://u/ana', '/map', 'bad url']) {
    for (const initial of [false, true]) assert.equal(redirectSystemPath({ path, initial }), path);
  }
});
