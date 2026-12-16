/**
 * census-layover L275 — what `createPostcard` puts on the WIRE for a layover postcard.
 *
 * The composer suite mocks this module wholesale, so it cannot see the HTTP
 * body. This file drives the real `createPostcard` against a fetch stub and
 * asserts the POST body: a layover postcard carries `layoverSessionId` and NO
 * location key (the server takes city/country from the layover and refuses a
 * location sent alongside it). Without this, dropping the field from the body
 * would create a layover postcard with no place at all and every suite above
 * would stay green (verifier mutant C-V1).
 */
import '../../context/__tests__/callOwnerFixture.ts';
import { observedOwnerAccessToken } from './observedOwnerSessionFixture.ts';
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));
import { freshToken } from '../apiToken.ts';
const savedBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  jest.mocked(freshToken).mockResolvedValue(observedOwnerAccessToken('me', 'initial'));
});
afterEach(() => {
  if (savedBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = savedBase;
});

import { createPostcard } from '../postcards.ts';

const LOCATION_KEYS = ['locationName', 'locationCity', 'locationCountry', 'locationLat', 'locationLng', 'placeId', 'canonicalLocationId'];

let bodies: Array<{ url: string; body: Record<string, unknown> }> = [];
const realFetch = global.fetch;
beforeEach(() => {
  bodies = [];
  global.fetch = jest.fn(async (url: any, init: any) => {
    bodies.push({ url: String(url), body: JSON.parse(String(init?.body ?? '{}')) });
    return { ok: true, status: 201, headers: new Headers(), json: async () => ({ id: 'post-1' }) } as any;
  }) as any;
});
afterEach(() => { global.fetch = realFetch; });

test('a layover postcard POSTs its layoverSessionId and no location key', async () => {
  const r = await createPostcard({ visibility: 'private', layoverSessionId: 'dddddddd-dddd-dddd-dddd-dddddddddddd', addToPassport: true });
  expect(r.ok).toBe(true);
  expect(bodies).toHaveLength(1);
  expect(bodies[0].url).toBe('https://api.test/api/postcards');
  expect(bodies[0].body.layoverSessionId).toBe('dddddddd-dddd-dddd-dddd-dddddddddddd');
  expect(bodies[0].body.visibility).toBe('private');
  for (const k of LOCATION_KEYS) expect(bodies[0].body).not.toHaveProperty(k);
});

test('an ordinary postcard POSTs its place and no layoverSessionId', async () => {
  await createPostcard({ locationCity: 'Tokyo', locationCountry: 'Japan', locationLat: 35.68, locationLng: 139.76 });
  expect(bodies[0].body).not.toHaveProperty('layoverSessionId');
  expect(bodies[0].body.locationCity).toBe('Tokyo');
  expect(bodies[0].body.locationLat).toBe(35.68);
});

import { completeUpload, uploadToSignedUrl } from '../postcards.ts';
for (const [status, body, accepted, uncertain] of [
  [200, { ok: true }, true, false],
  [200, { ok: true, mediaCount: 0, hasVideo: false }, true, false],
  [200, { ok: false }, false, true],
  [200, null, false, true],
  [200, { ok: true, pending: true }, false, true],
  [200, { ok: true, mediaCount: -1, hasVideo: true }, false, true],
  [202, { ok: true }, false, true],
  [400, { error: 'invalid_payload' }, false, false],
  [503, { error: 'db_error' }, false, true],
] as const) {
  test('completion ' + status + ' ' + JSON.stringify(body), async () => {
    jest.mocked(fetch).mockResolvedValueOnce({ status, headers: new Headers(), json: async () => body } as Response);
    const r = await completeUpload('post', 'slot', { mimeType: 'image/jpeg', fileSizeBytes: 10 });
    expect(r.ok).toBe(accepted);
    if (!r.ok) expect(r.uncertain).toBe(uncertain);
    expect(fetch).toHaveBeenCalledWith('https://api.test/api/postcards/post/media/slot/complete',
      expect.objectContaining({ method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store' }));
  });
}

test('cancellation while reading the local file stops the signed transfer', async () => {
  let active = true;
  jest.mocked(fetch).mockResolvedValueOnce({ blob: async () => { active = false; return {} as Blob; } } as Response);
  expect(await uploadToSignedUrl('https://upload.test/', 'file:///draft', 'image/jpeg', undefined, { isCurrent: () => active }))
    .toEqual({ ok: false, message: 'Upload cancelled' });
});

test('a retried shell uses the same keyed endpoint without adding the key to location or caption fields', async () => {
  for (let i=0; i<2; i++) await createPostcard({ caption: 'same' }, 'pu_test_12345');
  expect(bodies).toHaveLength(2);
  expect(bodies[0].url).toBe('https://api.test/api/postcards/drafts/pu_test_12345');
  expect(bodies[0].body).toEqual({ caption: 'same', visibility: 'public', addToPassport: true });
  expect(bodies[1]).toEqual(bodies[0]);
});
