/**
 * What the two place photo lookups make of an answer: an address the installed app can load, and how
 * long an answer without a photo may stand. A failed lookup says nothing about the place, so it may
 * not stand for a day. The answer that a place has no photo may: each new question can cost a search.
 *
 * Run: node --import tsx/esm --test src/services/__tests__/placePhotoAnswers.test.ts
 */
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { lookupFsqPhoto } from '../fsqPhotoLookup.ts';
import { lookupGooglePhoto } from '../googlePhotoLookup.ts';

const API = 'https://api.test';
const PASSED_ON = '/api/places/photo/media?ref=places%2Fdemo%2Fphotos%2Fone&w=800';
const PHOTO = 'https://images.test/place.jpg';
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE;

const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let asked: string[] = [];
let answer: () => Promise<Response>;
let place = 0;

const json = (body: unknown) => async () => ({ ok: true, status: 200, json: async () => body } as Response);
const without = (reason: string) => json({ photoUrl: null, reason });
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = API;
  asked = []; place++;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_800_000_000_000 });
  globalThis.fetch = (async (input: unknown) => { asked.push(String(input)); return answer(); }) as typeof fetch;
  console.warn = () => {};
});
afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  console.warn = realWarn;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

for (const [provider, lookup] of [['foursquare', lookupFsqPhoto], ['google', lookupGooglePhoto]] as const) {
  // Each test asks about a place of its own: the memory under test outlives a test.
  const ask = () => lookup(`Answer fixture ${provider} ${place}`, 45.5, -73.5, `node/${place}`);

  describe(`${provider}: the address`, () => {
    it('completes a photo the server passes on itself with the address of that server', async () => {
      answer = json({ photoUrl: PASSED_ON, source: 'google' });
      assert.equal(await ask(), API + PASSED_ON);
      assert.equal(await ask(), API + PASSED_ON, 'and remembers it that way');
      assert.equal(asked.length, 1);
    });

    it('does not double the slash of a server address that ends in one', async () => {
      process.env.EXPO_PUBLIC_API_BASE_URL = `${API}/`;
      answer = json({ photoUrl: PASSED_ON });
      assert.equal(await ask(), API + PASSED_ON);
    });

    it('leaves the path alone on a page that has no server address of its own', async () => {
      process.env.EXPO_PUBLIC_API_BASE_URL = '';
      answer = json({ photoUrl: PASSED_ON });
      assert.equal(await ask(), PASSED_ON);
    });

    for (const other of ['//elsewhere.test/api/places/photo/media?ref=x', '/api/me', 'file:///photo.jpg', '   ']) {
      it(`takes ${JSON.stringify(other)} for no photo`, async () => {
        answer = json({ photoUrl: other });
        assert.equal(await ask(), null);
      });
    }
  });

  describe(`${provider}: how long an answer stands`, () => {
    /** Asked at once, again just before `ms` have passed, and again just after. */
    async function asksAgainAfter(ms: number) {
      assert.equal(await ask(), null);
      answer = json({ photoUrl: PHOTO });
      mock.timers.tick(ms - SECOND);
      assert.equal(await ask(), null);
      assert.equal(asked.length, 1, 'not asked again before that');
      mock.timers.tick(2 * SECOND);
      assert.equal(await ask(), PHOTO);
      assert.equal(asked.length, 2);
    }

    it('asks again half a minute after our own server could not be reached', async () => {
      answer = async () => { throw new TypeError('Network request failed'); };
      await asksAgainAfter(30 * SECOND);
    });

    it('asks again half a minute after our own server answered with an error', async () => {
      answer = async () => ({ ok: false, status: 503 } as Response);
      await asksAgainAfter(30 * SECOND);
    });

    for (const reason of ['request_failed', 'foursquare_quota_exhausted', 'google_places_api_new_service_disabled', 'no_google_maps_key', 'dead_photo_link', 'a_reason_of_a_later_server']) {
      it(`asks again after ten minutes when the provider could not say: ${reason}`, async () => {
        answer = without(reason);
        await asksAgainAfter(10 * MINUTE);
      });
    }

    for (const reason of ['no_photo_found', 'unverified_place_identity']) {
      it(`does not pay again within a day for a settled answer: ${reason}`, async () => {
        answer = without(reason);
        await asksAgainAfter(24 * HOUR);
      });
    }

    it('keeps a photo for a day', async () => {
      answer = json({ photoUrl: PHOTO });
      await ask();
      mock.timers.tick(23 * HOUR);
      assert.equal(await ask(), PHOTO);
      assert.equal(asked.length, 1);
    });
  });

  it(`${provider}: an answer that stops halfway does not hold the place for good`, async () => {
    answer = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) } as unknown as Response);
    let first: string | null | undefined;
    void ask().then((url) => { first = url; });
    await settle();
    mock.timers.tick(10 * SECOND);
    await settle();
    assert.equal(first, null, 'the first question has ended');
    answer = json({ photoUrl: PHOTO });
    mock.timers.tick(31 * SECOND);
    assert.equal(await ask(), PHOTO);
  });
}
