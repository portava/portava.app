/**
 * Links that were sent before must still open as what they are, whichever web origin this build shares under.
 * Run: node --import tsx/esm --test src/constants/__tests__/appLinks.test.ts
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalMediaLink } from '../../features/telegraph/sharing/canonicalMediaLink.ts';
import { trailSourceFromLink } from '../../features/discovery/trails/trailContribution.ts';
import { legacySharedPostId } from '../postReference.ts';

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
