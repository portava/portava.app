/**
 * Signed-in reads over the fetch that a phone really has.
 *
 * React Native installs whatwg-fetch as the global fetch. For a GET or HEAD that must not
 * be cached it adds `_=<time>` to the address, and response.url reports the address with it.
 * Every other test puts its own fetch in place, so none of them could see that an answer was
 * refused for that stamp. Here the library is the real one; only the transport below it
 * (XMLHttpRequest) is a stand-in.
 */
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerAccessToken } from './observedOwnerSessionFixture.ts';
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: { listeners, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));
import { freshToken } from '../apiToken.ts';
import { fetchOwnedApi } from '../ownedApiRequest.ts';
import { withServiceRequest } from '../serviceRequest.ts';
import { checkSaved } from '../collections.ts';
import { requestMediaInteraction, _setTestOwnerTokenProvider } from '../../features/media/services/mediaActions.ts';
import { withInputBudget } from '../../platform/input-assistance/services/requestBudget.ts';
import { getCaptionAsrStatus } from '../media/captions.ts';
import { getCaptionTranslationStatus } from '../media/captionTranslation.ts';
import { dubbingAudioSource, getDubbingOptions } from '../media/dubbing.ts';
import { getGenerationDrafts } from '../media/generation.ts';
import { getImageUnderstandingStatus } from '../media/imageUnderstanding.ts';
import { apiCall } from '../media/uploadHttp.ts';

const phoneFetch = (require('whatwg-fetch') as { fetch: typeof fetch }).fetch;
const ownerId = '10000000-0000-4000-a000-000000000001', id = '20000000-0000-4000-a000-000000000001';
const token = observedOwnerAccessToken(ownerId, 'phone-session');
const saved = { fetch: globalThis.fetch, xhr: globalThis.XMLHttpRequest, base: process.env.EXPO_PUBLIC_API_BASE_URL };

let asked: string[] = [];
let answer: { body: unknown; headers?: Record<string, string>; movedTo?: string };
class Transport {
  method = ''; address = ''; status = 0; statusText = ''; responseURL = ''; response = ''; readyState = 0;
  onload: () => void = () => {};
  open(method: string, address: string) { this.method = method; this.address = address; asked.push(`${method} ${address}`); }
  setRequestHeader() {}
  abort() {}
  getAllResponseHeaders() { return Object.entries({ 'content-type': 'application/json', ...answer.headers }).map(([k, v]) => `${k}: ${v}`).join('\r\n'); }
  send() {
    setTimeout(() => {
      Object.assign(this, { status: 200, statusText: 'OK', readyState: 4, responseURL: answer.movedTo ?? this.address, response: this.method === 'HEAD' ? '' : JSON.stringify(answer.body) });
      this.onload();
    }, 0);
  }
}
beforeEach(() => {
  asked = [];
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  globalThis.XMLHttpRequest = Transport as unknown as typeof XMLHttpRequest;
  globalThis.fetch = phoneFetch;
  setDiscoveryViewerFromSession(ownerId); seedObservedOwnerSession(ownerId, 'phone-session');
  jest.mocked(freshToken).mockResolvedValue(token);
  _setTestOwnerTokenProvider(async () => token); // this one loads its token with import(), which this runner cannot
});
afterEach(() => {
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); jest.resetAllMocks(); _setTestOwnerTokenProvider(null);
  globalThis.fetch = saved.fetch; globalThis.XMLHttpRequest = saved.xhr;
  if (saved.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = saved.base;
});

const revisionKey = 'a'.repeat(64);
const video = { assetId: id, version: 1, revisionKey, durationMs: 2000, canEdit: true };
const wav = { 'content-type': 'audio/wav', 'x-ai-generated': 'synthetic-dubbing', 'cache-control': 'private, no-store', 'content-length': '48044' };
/** Some of these report a failure as a value. Here a failure always throws. */
const good = <T extends { ok?: boolean }>(value: T) => { if (value.ok !== true) throw new Error(`not read: ${JSON.stringify(value)}`); return value; };
async function inputRead() {
  const budget = withInputBudget();
  try { return await budget.fetch('https://api.test', '/api/input-assistance/policy', token); } finally { budget.done(); }
}
const reads: { name: string; read: () => Promise<unknown>; body?: unknown; headers?: Record<string, string> }[] = [
  { name: 'the shared signed-in request', read: () => fetchOwnedApi('/api/me/things') },
  { name: 'the shared signed-in request with a query', read: () => fetchOwnedApi('/api/me/things?limit=5&after=a%20b') },
  { name: 'the service request', read: () => withServiceRequest(request => request.fetch('https://api.test/api/trips', { cache: 'no-store' })) },
  { name: 'the saved state of a place', read: async () => good(await checkSaved('place', id)), body: { saved: true, collectionIds: [] } },
  { name: 'the media actions', read: async () => good(await requestMediaInteraction('GET', `/api/media/${id}/actions`)) },
  { name: 'the input assistance', read: inputRead },
  { name: 'the captions', read: () => getCaptionAsrStatus(video),
    body: { enabled: false, languages: [], sourceVersion: 1, revisionKey, consentEpoch: revisionKey, state: 'not_requested', canRevoke: false, current: true } },
  { name: 'the subtitle translation', read: () => getCaptionTranslationStatus(video),
    body: { enabled: true, allowedPairs: [{ source: 'en', target: 'fr' }], sourceVersion: 1, revisionKey, consentEpoch: 7, state: 'not_requested', canRevoke: false, current: true, cleanupPending: false } },
  { name: 'the dubbing options', read: () => getDubbingOptions({ assetId: id, userId: ownerId }), 
    body: { assetId: id, sourceVersion: 1, sourceKey: revisionKey, canEdit: true, enabled: false, languages: [{ code: 'en', label: 'English', ready: false }] } },
  { name: 'the check before dubbed sound plays (HEAD)', read: () => dubbingAudioSource({ assetId: id, userId: ownerId }, 'en-US'), headers: wav },
  { name: 'the drafts of AI creation', read: () => getGenerationDrafts(),
    body: { enabled: true, image: true, video: true, policyVersion: 'v1', disclosure: 'External AI generation', models: { image: { label: 'Image', estimateUsd: 1 }, video: { label: 'Video', estimateUsd: 1 } }, jobs: [] } },
  { name: 'the image understanding', read: () => getImageUnderstandingStatus(id),
    body: { postMediaId: id, sourceVersion: 7, mediaType: 'image', consent: 'none', processing: { enabled: true, provider: 'huggingface', policyVersion: 'hf-siglip-v1-reviewed', disclosure: 'Use the dedicated endpoint.' } } },
  { name: 'the upload status', read: () => apiCall('GET', '/api/uploads/1') },
];
for (const { name, read, body = {}, headers } of reads) {
  it(`${name}: a phone's answer is used`, async () => {
    answer = { body, headers };
    await expect(read()).resolves.toBeTruthy();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/^(GET|HEAD) https:\/\/api\.test\/api\/.*[?&]_=\d+$/); // the stamp was there
  });
  it(`${name}: an answer from another address is still refused`, async () => {
    for (const movedTo of ['https://other.test/api/me/things?_=1798102396563', 'https://api.test/api/elsewhere?_=1798102396563', 'https://api.test/api/elsewhere']) {
      answer = { body, headers, movedTo };
      await expect(read()).rejects.toThrow();
    }
  });
}
it('dubbed sound is played from the address without the stamp', async () => {
  answer = { body: {}, headers: wav };
  expect((await dubbingAudioSource({ assetId: id, userId: ownerId }, 'en-US')).uri).toBe(`https://api.test/api/media/${id}/dubbing/audio?language=en-US`);
});
