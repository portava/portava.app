import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { installApiLanguage, withApiLanguage } from '../apiLanguage.ts';
import { setActiveLocale } from '../core.ts';

const real = globalThis.fetch;
const env = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => { setActiveLocale('vi', {}); });
afterEach(() => {
  globalThis.fetch = real;
  setActiveLocale('en', null);
  if (env === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = env;
});

describe('what arrives at a server', () => {
  type Seen = Pick<IncomingMessage, 'method' | 'headers'> & { body: string };
  const seen: Seen[] = [];
  const servers: Server[] = [];
  let api = ''; let elsewhere = '';
  const listen = () => new Promise<string>((resolve) => {
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (part) => { body += part; });
      req.on('end', () => { seen.push({ method: req.method, headers: req.headers, body }); res.end(`answer to ${body}`); });
    });
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
  });
  before(async () => { [api, elsewhere] = [await listen(), await listen()]; });
  after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } });
  beforeEach(() => { seen.length = 0; process.env.EXPO_PUBLIC_API_BASE_URL = api; installApiLanguage(); });
  const languages = () => seen.map((request) => request.headers['accept-language']);
  const ownHeader = async (address: string) => { // what this Node sends by itself
    const { headers } = await real(address).then(() => seen.pop()!);
    return headers['accept-language'];
  };

  it('is the language of the app on every request to our API, beside everything the caller sent', async () => {
    const forms: HeadersInit[] = [{ Authorization: 'Bearer t', 'X-One': '1' }, new Headers({ Authorization: 'Bearer t', 'X-One': '1' }), [['Authorization', 'Bearer t'], ['X-One', '1']]];
    for (const headers of forms) {
      const answer = await fetch(`${api}/api/things`, { method: 'POST', headers, body: 'xin chào' });
      assert.equal(await answer.text(), 'answer to xin chào');
      assert.equal(new Headers(headers).has('Accept-Language'), false); // the caller's own object is left alone
    }
    await fetch(`${api}/api/things`);
    await fetch(new URL('/api/things?limit=5', api));
    assert.deepEqual(languages(), ['vi', 'vi', 'vi', 'vi', 'vi']);
    for (const request of seen.slice(0, 3)) {
      assert.deepEqual([request.method, request.headers.authorization, request.headers['x-one'], request.body], ['POST', 'Bearer t', '1', 'xin chào']);
    }
  });

  it('is not added for another server, to a Request, or over a language the caller chose', async () => {
    const own = await ownHeader(`${elsewhere}/api/things`);
    await fetch(`${elsewhere}/api/things`, { headers: { Authorization: 'Bearer t' } });
    await fetch(new Request(`${api}/api/things`));
    assert.deepEqual(languages(), [own, own]);
    seen.length = 0;
    for (const headers of [{ 'accept-LANGUAGE': 'fr' }, new Headers({ 'Accept-Language': 'fr' }), [['accept-language', 'fr']]] as HeadersInit[]) await fetch(`${api}/api/things`, { headers });
    assert.deepEqual(languages(), ['fr', 'fr', 'fr']);
  });

  it('can still be called off by the caller', async () => {
    const stop = new AbortController();
    stop.abort();
    await assert.rejects(fetch(`${api}/api/things`, { signal: stop.signal }), { name: 'AbortError' });
    assert.deepEqual(seen, []);
  });
});

describe('the wrapped fetch', () => {
  it('gives back the very answer, passes other requests on as they are, and is put around fetch only once', async () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    const answer = new Response('ok');
    const calls: unknown[][] = [];
    globalThis.fetch = Object.assign(async (...request: unknown[]) => { calls.push(request); return answer; }, { polyfill: true }) as typeof fetch;
    installApiLanguage();
    const wrapped = globalThis.fetch;
    installApiLanguage();
    assert.equal(globalThis.fetch, wrapped);
    assert.equal((wrapped as unknown as { polyfill: boolean }).polyfill, true);

    const headers = Object.freeze({ Authorization: 'Bearer t' });
    const { signal } = new AbortController();
    const init = Object.freeze({ headers, body: 'x', method: 'PUT', signal });
    assert.equal(await fetch('https://api.test/api/a', init), answer);
    assert.deepEqual(calls.pop(), ['https://api.test/api/a', { ...init, headers: { Authorization: 'Bearer t', 'Accept-Language': 'vi' } }]);

    await fetch('https://storage.test/object/1', init);
    const [address, sent] = calls.pop()!;
    assert.equal(address, 'https://storage.test/object/1');
    assert.equal(sent, init);
    await fetch('file:///photo.jpg');
    assert.deepEqual(calls.pop(), ['file:///photo.jpg']);
  });
});

describe('our own API', () => {
  const isOwn = (address: string) => 'Accept-Language' in withApiLanguage(address, {});

  it('is the configured server, in every way its address is written, and no server that only looks like it', () => {
    for (const base of ['https://api.test', 'https://api.test/', 'https://API.test:443']) {
      process.env.EXPO_PUBLIC_API_BASE_URL = base;
      assert.ok(isOwn(`${base.replace(/\/$/, '')}/api/me`), base);
      assert.ok(isOwn(new URL('/api/me', base).href), base);
      assert.ok(isOwn('/api/me'), base);
      for (const other of ['https://api.test.evil.example/api/me', 'https://api.test:8443/api/me', 'http://api.test/api/me', 'https://api.test@evil.example/api/me', 'blob:https://api.test/1', '/fonts/a.ttf', 'data:text/plain,x', '']) {
        assert.ok(!isOwn(other), `${base} ${other}`);
      }
    }
  });

  it('is /api on the server of the page when no address is configured', () => {
    process.env.EXPO_PUBLIC_API_BASE_URL = '';
    const page = globalThis as { window?: unknown };
    const before = page.window;
    page.window = { location: { origin: 'https://portava.test' } };
    try {
      assert.deepEqual(['/api/me', 'https://portava.test/api/me', 'https://portava.test/logo.png', 'https://other.test/api/me'].map(isOwn), [true, true, false, false]);
    } finally { if (before === undefined) delete page.window; else page.window = before; }
  });
});
