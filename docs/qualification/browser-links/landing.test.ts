// Runs inside the temporary mobile root beside the extracted public-tour files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { redirectSystemPath } from './app/+native-intent.ts';
import { classifyBrowserLink } from './src/lib/browserLinkPolicy.ts';
import { canonicalUrl, isAppOrigin } from './src/constants/canonicalUrl.ts';

const { extractExpoPathFromURL } = createRequire(import.meta.url)('expo-router/build/fork/extractPathFromURL.js');
const html = readFileSync('../public-tour/index.html', 'utf8');
const source = readFileSync('../public-tour/open-rumazi.js', 'utf8');
const href = html.match(/href="([^"]+)" data-open-rumazi hidden/)![1];
const invite = '/invite/test-token';

test('the public tour offers a root launch and keeps the web waitlist after a refused launch', async () => {
  assert.match(html, /<form [^>]*data-waitlist /);
  const button = { href, hidden: true };
  const window: { top?: unknown } = {};
  window.top = window;
  const attempts: string[] = [];
  const location = {
    pathname: invite, search: '?from=share', hash: '#open-rumazi',
    assign(url: string) { attempts.push(url); throw Error('Cancelled by the browser'); },
  };
  const context = {
    window, location, history: { replaceState(_: unknown, __: string, path: string) {
      assert.equal(path, invite + location.search);
      location.hash = '';
    } },
    navigator: { userAgent: 'iPhone' }, performance: { getEntriesByType: () => [{ type: 'navigate' }] },
    document: { visibilityState: 'visible', querySelector: (key: string) => key === '[data-open-rumazi]' ? button : {} },
  };
  runInNewContext(source, context);
  runInNewContext(source, context);
  assert.deepEqual(attempts, ['travelbuddy:///']);
  assert.equal(button.hidden, false);
  // A control documenting the lost destination. A root launch is not a deep-link pass.
  assert.equal(classifyBrowserLink(href).kind, 'blocked');
  for (const initial of [true, false]) {
    assert.equal(extractExpoPathFromURL([], await redirectSystemPath({ path: href, initial })), '');
  }
});

test('direct native and HTTPS invitation links retain their destination on both paths', async () => {
  for (const path of [canonicalUrl(invite), 'travelbuddy://' + invite]) {
    assert.deepEqual(classifyBrowserLink(path), { kind: 'internal', path: invite, url: path });
    for (const initial of [true, false]) {
      assert.equal(extractExpoPathFromURL([], await redirectSystemPath({ path, initial })), invite.slice(1));
    }
  }
});

test('www links recognized by the app still stay on the browser path', () => {
  const www = new URL(canonicalUrl(invite));
  www.hostname = 'www.' + www.hostname;
  assert.equal(isAppOrigin(www.origin), true);
  assert.equal(classifyBrowserLink(www.href).kind, 'web');
});
