import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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

// The router's own reading of a system link, so that the test meets what really happens to one.
const { extractExpoPathFromURL } = createRequire(import.meta.url)('expo-router/build/fork/extractPathFromURL.js') as { extractExpoPathFromURL: (prefixes: string[], url: string) => string };

test('the text of a link reaches its page unchanged, also with percent signs and separators', () => {
  const text = 'Is it 100% dry + warm near %20 & é = ? #1';
  for (const scheme of ['travelbuddy://', 'travelbuddy:///', 'com.passporttravelbuddy.app://']) for (const initial of [false, true]) {
    const link = `${scheme}trip/T1?telegraphPrompt=${encodeURIComponent(text)}&telegraphMeetupLocation=${encodeURIComponent('50% Hall')}#top`;
    const [page, query] = extractExpoPathFromURL([], redirectSystemPath({ path: link, initial })).split(/\?(.*)/s);
    assert.equal(page, 'trip/T1');
    assert.deepEqual([...new URLSearchParams(query)], [['telegraphPrompt', text], ['telegraphMeetupLocation', '50% Hall']]);
  }
});

test('a link with a damaged percent sign opens its page instead of stopping the app', () => {
  assert.equal(extractExpoPathFromURL([], redirectSystemPath({ path: 'travelbuddy://trip/t1?telegraphPrompt=100%', initial: true })), 'trip/t1?telegraphPrompt=100%');
});

test('website links and the links of the development tools are left to the router', () => {
  for (const path of ['https://rumazi.com/trip/t1?telegraphPrompt=100%25', 'exp://localhost/--/trip/t1?telegraphPrompt=100%25',
    'exp+travel-buddy://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081', 'travelbuddy://expo-development-client/?url=http%3A%2F%2Flocalhost%3A8081']) {
    assert.equal(redirectSystemPath({ path, initial: true }), path);
  }
});
