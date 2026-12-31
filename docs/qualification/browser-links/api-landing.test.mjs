// Run from artifacts/api-server with node --import tsx/esm --test.
// The loopback router serves the actual private share page without a database.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const api = new URL('../../../artifacts/api-server/', import.meta.url);
const require = createRequire(new URL('package.json', api));
const express = require('express');
const router = (await import(new URL('src/routes/wellKnownShare.ts', api).href)).default;
const { classifyBrowserLink } = await import('../../../travel-buddy-standalone/src/lib/browserLinkPolicy.ts');

test('a web invite stays private and its manual and automatic buttons lead to the same mobile destination', async t => {
  const app = express();
  app.use(router);
  const server = app.listen(0, '127.0.0.1');
  const saved = process.env.APPLE_APP_ID_PREFIX;
  t.after(async () => {
    if (saved == null) delete process.env.APPLE_APP_ID_PREFIX;
    else process.env.APPLE_APP_ID_PREFIX = saved;
    await new Promise(resolve => server.close(resolve));
  });
  await once(server, 'listening');
  const get = path => fetch('http://127.0.0.1:' + server.address().port + path, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  const path = '/invite/test-token';
  for (const associated of [false, true]) {
    if (associated) process.env.APPLE_APP_ID_PREFIX = 'A1B2C3D4E5';
    else delete process.env.APPLE_APP_ID_PREFIX;
    const r = await get(path + '?redirect=https://outside.example&token=wrong');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /private, no-store/);
    const html = await r.text();
    assert.match(html, /noindex, nofollow/);
    assert.doesNotMatch(html, /outside\.example|wrong/);
    const href = html.match(/data-open-rumazi href="([^"]+)"/)?.[1];
    assert.equal(href, 'travelbuddy://invite/test-token');
    assert.deepEqual(classifyBrowserLink(href), { kind: 'internal', path, url: href });
    const script = await (await get('/open-rumazi.js')).text();
    assert.equal(html.includes('src="/open-rumazi.js"'), !associated);
    assert.equal(script.length === 0, associated);
    for (const type of ['navigate', 'reload', 'back_forward']) {
      const attempts = [];
      const window = {};
      window.top = window;
      runInNewContext(script, {
        window, navigator: { userAgent: 'iPhone' },
        document: { visibilityState: 'visible', querySelector: () => ({ href }) },
        location: { hostname: 'rumazi.com', assign(url) { attempts.push(url); throw Error('Cancelled'); } },
        performance: { getEntriesByType: () => [{ type }] },
      });
      assert.deepEqual(attempts, associated || type !== 'navigate' ? [] : [href]);
    }
  }
});
