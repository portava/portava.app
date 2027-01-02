import React from 'react';
import { Text } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { useHydratedMedia } from '../mediaUrl.ts';
import { _resetBatchSignCache, _setTestSignTokenProvider } from '../../lib/batchSignMedia.ts';
import {
  _resetDiscoveryViewerScopeForTests, invalidateDiscoveryCaches,
  noteDiscoveryViewer, viewerKeyForToken,
} from '../discoveryViewerScope.ts';

type Request = { urls: string[]; transform?: { width?: number; quality?: number } };
const calls: Request[] = [];
const originalFetch = globalThis.fetch;
const originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let token: string | null;
let gate: Promise<void> | undefined;
const ref = (n: number) => `post-media/test/${n}.jpg`;

function Tile({ id, uri, width, quality = 80 }: { id: number; uri: string; width?: number; quality?: number }) {
  const { resolved, loading } = useHydratedMedia([uri], width ? { width, quality } : undefined);
  if (Object.keys(resolved).some(key => key !== uri)) throw new Error('Another tile received this result');
  return <Text testID={String(id)}>{loading || resolved[uri] === undefined ? 'pending' : resolved[uri] ?? 'unavailable'}</Text>;
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  calls.length = 0;
  gate = undefined;
  token = 'fixture-a';
  noteDiscoveryViewer(viewerKeyForToken(token));
  _resetBatchSignCache();
  _setTestSignTokenProvider(async () => token);
  globalThis.fetch = async (input, init) => {
    if (!String(input).endsWith('/api/media/sign')) throw new Error('Unexpected endpoint');
    const call = JSON.parse(String(init?.body)) as Request;
    const owner = token;
    const count = calls.push(call);
    if (gate) await gate;
    const signed = Object.fromEntries(call.urls.map(uri => [uri,
      uri === ref(7) ? null : `https://images.test/${owner}/${call.transform?.width ?? 'full'}/${uri}?n=${count}`,
    ]));
    return { ok: true, json: async () => ({ signed, ttlSeconds: 3600 }) } as Response;
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  _setTestSignTokenProvider(null);
  _resetBatchSignCache();
  _resetDiscoveryViewerScopeForTests();
  if (originalBase == null) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

it('batches same-turn Grid renders in bounded groups and isolates duplicate and denied items', async () => {
  const tiles = Array.from({ length: 121 }, (_, id) => <Tile key={id} id={id} uri={ref(id % 120)} width={576} />);
  await render(<>{tiles}</>);
  await waitFor(() => expect(screen.queryAllByText('pending')).toHaveLength(0));
  expect(screen.getByTestId('7')).toHaveTextContent('unavailable');
  expect(screen.getByTestId('120')).toHaveTextContent(/^https:\/\/images\.test\/fixture-a\/576\/post-media\/test\/0\.jpg\?n=\d+$/);
  expect(screen.getAllByText(/images.test/)).toHaveLength(120);
  expect(calls.map(c => c.urls.length)).toEqual([50, 50, 20]);
  expect(new Set(calls.flatMap(c => c.urls)).size).toBe(120);
});

it('groups only identical transforms and leaves public URLs and video streams alone', async () => {
  await render(<>
    <Tile id={0} uri={ref(1)} width={576} />
    <Tile id={1} uri={ref(1)} width={891} />
    <Tile id={2} uri={ref(1)} width={576} quality={70} />
    <Tile id={3} uri="https://images.test/public" />
    <Tile id={4} uri="post-media/test/clip.mp4" />
    <Tile id={5} uri={ref(2)} width={576} />
  </>);
  await waitFor(() => expect(screen.queryAllByText('pending')).toHaveLength(0));
  expect(screen.getByTestId('3')).toHaveTextContent('https://images.test/public');
  expect(screen.getByTestId('1')).toHaveTextContent(/\/891\//);
  expect(calls).toHaveLength(4);
  expect(calls).toEqual(expect.arrayContaining([
    { urls: [ref(1), ref(2)], transform: { width: 576, quality: 80 } },
    { urls: [ref(1)], transform: { width: 891, quality: 80 } },
    { urls: [ref(1)], transform: { width: 576, quality: 70 } },
    { urls: ['post-media/test/clip.mp4'] },
  ]));
});

it('discards a late batch across account switch, a same-user withdrawal and logout', async () => {
  let release!: () => void;
  gate = new Promise<void>(resolve => { release = resolve; });
  await render(<><Tile id={0} uri={ref(1)} width={576} /><Tile id={1} uri={ref(2)} width={576} /></>);
  await waitFor(() => expect(calls.length).toBeGreaterThan(0));
  gate = undefined;
  await act(async () => { token = 'fixture-b'; noteDiscoveryViewer(viewerKeyForToken(token)); });
  await waitFor(() => expect(screen.getAllByText(/fixture-b/)).toHaveLength(2));
  await act(async () => { release(); });
  expect(screen.queryAllByText(/fixture-a/)).toHaveLength(0);
  expect(screen.getAllByText(/fixture-b/)).toHaveLength(2);
  const previous = calls.length;
  await act(async () => { invalidateDiscoveryCaches(); });
  await waitFor(() => expect(calls.length).toBeGreaterThan(previous));
  expect(screen.getAllByText(/fixture-b/)).toHaveLength(2);
  await act(async () => { token = null; noteDiscoveryViewer(viewerKeyForToken(token)); });
  await waitFor(() => expect(screen.getAllByText('unavailable')).toHaveLength(2));
  expect(calls.map(c => c.urls.length)).toEqual([2, 2, 2]);
});

it('reuses a signed tile after remount and ignores an earlier size resolving after replacement', async () => {
  const tile = (width: number) => <Tile id={0} uri={ref(3)} width={width} />;
  const view = await render(tile(576));
  await waitFor(() => expect(screen.getByTestId('0')).toHaveTextContent(/\/576\//));
  const first = screen.getByTestId('0').props.children;
  await view.rerender(<></>);
  await view.rerender(tile(576));
  await waitFor(() => expect(screen.getByTestId('0')).toHaveTextContent(first));
  expect(calls).toHaveLength(1);

  // Keep the middle size in flight until its replacement has actually rendered.
  let release!: () => void;
  gate = new Promise<void>(done => { release = done; });
  try {
    await view.rerender(tile(891));
    await waitFor(() => expect(calls).toHaveLength(2));
    gate = undefined;
    await view.rerender(tile(1080));
    await waitFor(() => expect(screen.getByTestId('0')).toHaveTextContent(/\/1080\//));
  } finally {
    await act(async () => { release(); });
  }
  expect(screen.getByTestId('0')).toHaveTextContent(/\/1080\//);
  expect(calls.map(c => [c.transform?.width, c.urls.length])).toEqual([[576, 1], [891, 1], [1080, 1]]);
  expect(calls.every(c => c.urls[0] === ref(3))).toBe(true);
});
