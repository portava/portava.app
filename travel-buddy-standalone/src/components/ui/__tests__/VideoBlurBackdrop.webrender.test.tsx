// Use expo-image's actual web renderer so an unauthenticated img cannot hide behind a native mock.
jest.unmock('expo-image');

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { VideoBlurBackdrop } from '../VideoBlurBackdrop.tsx';
import { _resetBatchSignCache, _setTestSignTokenProvider } from '../../../lib/batchSignMedia.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

it('renders the resolved poster with a CSS blur and retires it at logout', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const originalFetch = globalThis.fetch;
  const base = process.env.EXPO_PUBLIC_API_BASE_URL;
  const ref = 'post-media/owner/cover.jpg';
  const approved = 'https://cdn.example.test/resolved.jpg';
  const token = 'header.' + btoa(JSON.stringify({ sub: 'fixture' })) + '.synthetic';
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  try {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    setDiscoveryViewerFromSession('fixture');
    _setTestSignTokenProvider(async () => token);
    globalThis.fetch = async url => {
      if (!String(url).endsWith('/api/media/sign')) throw new Error('Unexpected endpoint');
      calls++;
      await gate;
      return { ok: true, status: 200, json: async () => ({ signed: { [ref]: approved }, ttlSeconds: 120 }) } as Response;
    };
    await act(async () => { root.render(<VideoBlurBackdrop uri={ref} />); });
    expect(host.querySelector('img')).toBeNull();
    expect(calls).toBe(1);
    await act(async () => { release(); });
    const img = host.querySelector('img');
    expect(img?.getAttribute('src')).toBe(approved);
    expect(img?.style.filter).toBe('blur(22px)');
    await act(async () => { setDiscoveryViewerFromSession(null); });
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('[role=button]')).toBeNull();
    expect(host.textContent).not.toContain('Image unavailable');
    expect(calls).toBe(1);
  } finally {
    release();
    await act(async () => { root.unmount(); });
    host.remove();
    globalThis.fetch = originalFetch;
    _setTestSignTokenProvider(null);
    _resetBatchSignCache();
    _resetDiscoveryViewerScopeForTests();
    if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
    else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  }
});
