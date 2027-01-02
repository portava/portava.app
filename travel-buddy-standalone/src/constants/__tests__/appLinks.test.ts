/**
 * Links that were sent before must still open as what they are, whichever web origin this build shares under.
 * Run: node --import tsx/esm --test src/constants/__tests__/appLinks.test.ts
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalMediaLink } from '../../features/telegraph/sharing/canonicalMediaLink.ts';
import { trailSourceFromLink } from '../../features/discovery/trails/trailContribution.ts';
import { legacySharedPostId } from '../postReference.ts';

import { makeWebFallback } from '../../services/passportShareUtils.ts';
import { makeStampShareLinks } from '../../services/stampShareUtils.ts';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module'; import { fileURLToPath, URL } from 'node:url';
import { redirectSystemPath } from '../../../app/+native-intent.ts';

const ID = '7f3c1a52-9d0e-4b6f-8a21-0c5d9e7b1f43';
const API = 'https://rumazi-production-api.onrender.com';
const SITE = 'https://rumazi.com';
const EARLIER = 'https://portava.replit.app'; // what builds shared under until October 2026
const before = { web: process.env.EXPO_PUBLIC_WEB_ORIGIN, api: process.env.EXPO_PUBLIC_API_BASE_URL };
const set = (name: string, value?: string) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
const build = (web?: string, api?: string) => { set('EXPO_PUBLIC_WEB_ORIGIN', web); set('EXPO_PUBLIC_API_BASE_URL', api); };
afterEach(() => build(before.web, before.api));

const readers = {
  'a chat message': (url: string) => canonicalMediaLink(url)?.objectId ?? null,
  'an older shared post': (url: string) => legacySharedPostId(url),
  'a trail': (url: string) => trailSourceFromLink(url)?.sourceId ?? null,
};
for (const [name, read] of Object.entries(readers)) {
  describe(name, () => {
    for (const [web, api] of [[API, API], [SITE, API], [undefined, API], [undefined, undefined]] as const) {
      it(`shared under ${web ?? 'no origin'}: a link of any production address, now or earlier, is the app's`, () => {
        build(web, api);
        assert.equal(read(`${SITE}/posts/${ID}`), ID);
        assert.equal(read(`${EARLIER}/posts/${ID}`), ID);
        assert.equal(read(`https://www.rumazi.com/posts/${ID}`), ID); // typed by hand, or copied from a browser
        if (api) assert.equal(read(`${API}/posts/${ID}`), ID);
      });
    }
    it('any other address is not', () => {
      build(SITE, API);
      for (const url of [`https://rumazi.com.example.org/posts/${ID}`, `https://notrumazi.com/posts/${ID}`, `https://www.rumazi.com.example.org/posts/${ID}`, `https://api.rumazi.com/posts/${ID}`, `https://rumazi.com@example.org/posts/${ID}`,
        `https://rumazi-staging.onrender.com/posts/${ID}`, `https://portava-beta.replit.app/posts/${ID}`, `http://rumazi.com/posts/${ID}`, `${SITE}/posts/${ID}/edit`, `${SITE}/posts/none`]) assert.equal(read(url), null, url);
    });
  });
}

it('ships verified profile and stamp URLs even when the API uses its Render hostname', () => {
  build(SITE, API);
  const stamp = { id: ID } as Parameters<typeof makeStampShareLinks>[0];
  assert.equal(makeWebFallback('ana'), SITE + '/u/ana');
  assert.equal(makeStampShareLinks(stamp, 'ana').webUrl, SITE + '/u/ana?stamp=' + ID);
  assert.equal(makeStampShareLinks(stamp).webUrl, SITE + '/stamp/' + ID);
});

it('routes shared links on cold and warm starts, with the original query intact', async () => {
  const { extractExpoPathFromURL } = createRequire(import.meta.url)('expo-router/build/fork/extractPathFromURL.js');
  const { expo } = JSON.parse(readFileSync(fileURLToPath(new URL('../../../app.json', import.meta.url).href), 'utf8'));
  const verified = expo.android.intentFilters.filter((f: {autoVerify: boolean}) => f.autoVerify);
  assert.equal(verified.length, 1);
  const data: {path?: string, pathPrefix?: string, host?: string}[] = verified[0].data;
  assert.deepEqual(data.map(d => d.host).filter(Boolean), ['rumazi.com']);
  const matches = (path: string) => data.some(d => d.path === path || (d.pathPrefix && path.startsWith(d.pathPrefix)));
  // Android distinguishes https://rumazi.com from https://rumazi.com/ before Expo Router sees the link.
  const links = ['', '/', '/update-password?code=test', '/u/ana?stamp=' + ID, '/passport/ana', '/passport/event/test-token',
    '/invite/test-token', '/event/' + ID + '?share=hello%2Bworld%26again',
    ...['stamp','posts','trip','trips','plan','place','memory','gems','buddy','shared-moments'].map(type => '/' + type + '/' + ID)];
  for (const path of links) {
    assert.ok(matches(path.split('?')[0]), path);
    for (const initial of [true, false]) {
      const link = await redirectSystemPath({ path: SITE + path, initial });
      assert.equal(extractExpoPathFromURL([], link), path.slice(1));
    }
  }
  for (const path of ['/api/healthz', '/.well-known/assetlinks.json', '/auth/callback', '/user', '/stamps', '/update-password-extra', '/assets/brand/share.jpg']) {
    assert.equal(matches(path), false, path);
  }
});
