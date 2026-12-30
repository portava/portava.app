// This file runs beside the copied app in a disposable directory.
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

function visit(pathname: string, search = '', hash = '#open-rumazi', historyBlocked = false) {
  const button = { href, hidden: true }, join = { hidden: false };
  const window: { top?: unknown } = {};
  window.top = window;
  const attempts: string[] = [], replacements: string[] = [];
  const location = {
    pathname, search, hash,
    assign(url: string) { attempts.push(url); throw Error('Cancelled by the browser'); },
  };
  const context = {
    window, location, URLSearchParams, history: { replaceState(_: unknown, __: string, path: string) {
      if (historyBlocked) throw Error('history disabled');
      replacements.push(path);
      location.hash = '';
    } },
    navigator: { userAgent: 'iPhone' }, performance: { getEntriesByType: () => [{ type: 'navigate' }] },
    document: { visibilityState: 'visible', querySelector: (key: string) => key === '[data-open-rumazi]' ? button : join },
  };
  runInNewContext(source, context);
  runInNewContext(source, context);
  return { attempts, replacements, button, join };
}

test('a cancelled invite keeps the exact manual destination and web fallback, without retrying on return', () => {
  assert.match(html, /<form [^>]*data-waitlist /);
  assert.match(html, /<script defer src="\/open-rumazi\.js"/);
  const search = '?from=share&redirect=https://unrelated.example&token=other';
  const result = visit(invite, search);
  assert.deepEqual(result.replacements, [invite + search]);
  assert.deepEqual(result.attempts, ['travelbuddy://' + invite]);
  assert.deepEqual(result.button, { hidden: false, href: result.attempts[0] });
  for (const manual of [visit(invite, '', ''), visit(invite, '', '#open-rumazi', true)]) {
    assert.deepEqual(manual.attempts, []);
    assert.deepEqual(manual.button, result.button);
  }
});

test('only the exact tour home button enters the app session gate', () => {
  const home = visit('/');
  assert.deepEqual(home.attempts, [href]);
  assert.deepEqual(classifyBrowserLink(home.button.href), { kind: 'internal', path: '/', url: 'travelbuddy:///' });
  for (const variant of ['travelbuddy://', 'travelbuddy:////', 'travelbuddy:///?redirect=/admin',
    'travelbuddy:///#access_token=test', 'travelbuddy:///admin/..']) {
    assert.equal(classifyBrowserLink(variant).kind, 'blocked', variant);
  }
});

test('canonical, www, both app-link forms and the tour button open the same cold and warm invite', async () => {
  const www = new URL(canonicalUrl(invite));
  www.hostname = 'www.' + www.hostname;
  assert.equal(isAppOrigin(www.origin), true);
  for (const path of [canonicalUrl(invite), www.href, 'travelbuddy://invite/test-token', visit(invite).button.href]) {
    assert.deepEqual(classifyBrowserLink(path), { kind: 'internal', path: invite, url: path });
    for (const initial of [true, false]) {
      assert.equal(extractExpoPathFromURL([], await redirectSystemPath({ path, initial })), invite.slice(1));
    }
  }
});

test('the page and browser agree on public paths and only forward approved share parameters', () => {
  for (const raw of [
    ...['post','posts','trip','trips','event','place','memory','stamp','gems','shared-moments','buddy','plan','media-viewer','invite']
      .map(family => '/' + family + '/test-token?redirect=other&id=other'),
    '/passport/event/public-qr', '/passport/ana/?stamp=photo&via=qr', '/u/%40ana?via=qr&x=other',
    '/event/abc?share=share-token&return=elsewhere', '/invite/%74est-token/',
  ]) {
    const url = new URL(canonicalUrl(raw));
    const expected = classifyBrowserLink(url.href);
    assert.equal(expected.kind, 'internal', raw);
    const result = visit(url.pathname, url.search);
    assert.equal(result.attempts.length, 1);
    assert.equal(result.button.href, 'travelbuddy://' + expected.path);
    assert.equal(result.attempts[0], result.button.href);
    const actual = classifyBrowserLink(result.button.href);
    assert.equal(actual.kind, 'internal');
    assert.equal(actual.path, expected.path);
  }
});

test('malformed, private and ambiguous paths never start the app or change history', () => {
  for (const raw of [
    '//outside.example', '/auth/callback', '/admin/delete', '/trip/new', '/memory/edit', '/passport/trust',
    '/invite/', '/invite/%2f', '/invite/%252e', '/invite/..', '/invite/a/b', '/invite/%ff', '/invite/%00',
    '/invite/' + 'a'.repeat(257), '/u/name?via=no', '/event/e?share=1&share=2', '/passport/ana?stamp=x%26id',
  ]) {
    const [pathname, search] = raw.split('?');
    const result = visit(pathname, search);
    assert.deepEqual(result.attempts, [], raw);
    assert.deepEqual(result.replacements, [], raw);
    assert.equal(result.button.hidden, true, raw);
    assert.equal(result.join.hidden, false, raw);
  }
});
