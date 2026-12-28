import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { lookupFsqPhoto } from '../fsqPhotoLookup.ts';
import { lookupGooglePhoto } from '../googlePhotoLookup.ts';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

for (const [provider, lookup] of [['foursquare', lookupFsqPhoto], ['google', lookupGooglePhoto]] as const) {
  describe(`${provider} cache preserves place identity`, () => {
    it('does not reuse a photo between same-name adjacent branches or different IDs', async () => {
      const requests: URL[] = [];
      globalThis.fetch = (async input => {
        requests.push(new URL(String(input), 'https://test.invalid'));
        return { ok: true, json: async () => ({ photoUrl: `https://test.invalid/${requests.length}.jpg` }) } as Response;
      }) as typeof fetch;
      const name = `Identity fixture ${provider}`;
      const first = await lookup(name, 16.07381, 108.2183, 'node/2704');
      const adjacent = await lookup(name, 16.07382, 108.2183, 'node/2704');
      const otherId = await lookup(name, 16.07382, 108.2183, 'node/2705');
      assert.notEqual(first, adjacent);
      assert.notEqual(adjacent, otherId);
      assert.equal(requests.length, 3);
      assert.equal(await lookup(name, 16.07381, 108.2183, 'node/2704'), first);
      assert.equal(requests.length, 3, 'an identical request still reuses its verified cache');
    });
  });
}

for (const [name, lookup] of [['primary', lookupFsqPhoto], ['secondary', lookupGooglePhoto]] as const) {
  it(`resolves a stored Google media reference from the ${name} lookup on the active API`, async () => {
    const previous = process.env.EXPO_PUBLIC_API_BASE_URL;
    const relative = '/api/places/photo/media?ref=places%2Fdemo%2Fphotos%2Fphoto&w=800';
    try {
      for (const host of ['https://rumazi-staging.onrender.com', 'https://rumazi-production-api.onrender.com']) {
        process.env.EXPO_PUBLIC_API_BASE_URL = host;
        globalThis.fetch = async () => ({ ok: true, json: async () => ({ photoUrl: relative, cached: true }) } as Response);
        assert.equal(await lookup('Image test ' + name + host, 45.5, -73.5), host + relative);
      }
    } finally {
      if (previous === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
      else process.env.EXPO_PUBLIC_API_BASE_URL = previous;
    }
  });

  it(`allows a second ${name} lookup when a brief outage clears`, async () => {
    const originalNow = Date.now;
    let calls = 0;
    try {
      const start = originalNow();
      Date.now = () => start;
      globalThis.fetch = async () => {
        calls++;
        return { ok: calls > 1, json: async () => ({ photoUrl: 'https://example.org/place.jpg' }) } as Response;
      };
      const get = () => lookup('Recover ' + name, 1, 2);
      assert.equal(await get(), null);
      assert.equal(await get(), null);
      assert.equal(calls, 1);
      Date.now = () => start + 31_000;
      assert.equal(await get(), 'https://example.org/place.jpg');
      assert.equal(calls, 2);
    } finally { Date.now = originalNow; }
  });
}
