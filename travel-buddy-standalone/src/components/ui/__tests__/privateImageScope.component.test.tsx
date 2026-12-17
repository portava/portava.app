import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Avatar } from '../Avatar.tsx';
import { AvatarImage, DisplayMediaImage } from '../DisplayMediaImage.tsx';
import { _setTestSignTokenProvider, _getCacheSize, lastSignOutcome } from '../../../lib/batchSignMedia.ts';
import {
  invalidateDiscoveryCaches, noteDiscoveryViewer, viewerKeyForToken,
} from '../../../services/discoveryViewerScope.ts';

const ref = 'profile-media/avatars/owner/photo.jpg';
const origin = 'https://fixture.example.test';
const originalOrigin = process.env.EXPO_PUBLIC_SUPABASE_URL;
// The merged signer (origin/main) refuses to sign without a valid API origin.
const originalApiBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = globalThis.fetch;
// Forward source, native cache policy and error callbacks without loading bytes.
jest.mock('expo-image', () => ({
  ...jest.requireActual('expo-image'),
  Image: require('react-native').View,
}));

const mockForget = jest.fn();
let token: string | null;
let next: Promise<Response> | undefined;
let requests: { urls: string[]; transform?: { width: number; quality: number } }[];
const response = (key: string, value: string | null) => ({
  ok: true, status: 200, json: async () => ({ signed: { [key]: value }, ttlSeconds: 3600 }),
}) as Response;

function pause() {
  let finish!: (response: Response) => void;
  next = new Promise<Response>(resolve => { finish = resolve; });
  return finish;
}

function viewer(id: string | null) {
  token = id;
  noteDiscoveryViewer(viewerKeyForToken(id));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = origin;
  process.env.EXPO_PUBLIC_API_BASE_URL = "https://api.example.test";
  requests = [];
  next = undefined;
  viewer('one');
  _setTestSignTokenProvider(async () => token);
  globalThis.fetch = (async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body);
    const delayed = next;
    next = undefined;
    return delayed ?? response(body.urls[0], `${origin}/signed/${token}/${requests.length}`);
  }) as typeof fetch;
});

afterEach(() => {
  viewer(null);
  globalThis.fetch = originalFetch;
  _setTestSignTokenProvider(null);
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_SUPABASE_URL;
  else process.env.EXPO_PUBLIC_SUPABASE_URL = originalOrigin;
  if (originalApiBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalApiBase;
});

const images = () => screen.container.queryAll(el => typeof el.props.source?.uri === 'string');
const urls = () => images().map(el => el.props.source.uri);

it('keeps private avatars off disk and binds no raw ref while waiting for authorization', async () => {
  const finish = pause();
  await render(<Avatar uri={ref} name="Maya Chen" />);
  expect(urls()).toEqual([]);
  expect(screen.getByText('MC')).toBeTruthy();
  await act(async () => { finish(response(ref, origin + '/signed/one')); });
  expect(urls()).toEqual([origin + '/signed/one']);
  expect(images()[0].props.cachePolicy).toBe('none');
});

it('removes the previous signed avatar immediately on switch, denial, regrant and logout', async () => {
  await render(<Avatar uri={ref} name="Maya Chen" />);
  expect(urls()).toEqual([origin + '/signed/one/1']);
  const finish = pause();
  await act(async () => viewer('two'));
  expect(urls()).toEqual([]);
  await act(async () => finish(response(ref, null)));
  expect(lastSignOutcome(ref)).toBe('denied');
  expect(_getCacheSize()).toBe(0);
  expect(urls()).toEqual([]);
  await act(async () => invalidateDiscoveryCaches());
  expect(urls()).toEqual([origin + '/signed/two/3']);
  await act(async () => viewer(null));
  expect(urls()).toEqual([]);
  expect(_getCacheSize()).toBe(0);
});

it('hides the old private avatar while resolving a recycled row, even after an earlier load error', async () => {
  const card = (uri: string) => <Avatar uri={uri} name="Maya Chen" />;
  await render(card(ref));
  const finish = pause();
  const second = 'profile-media/avatars/second.jpg';
  await screen.rerender(card(second));
  expect(urls()).toEqual([]);
  await act(async () => finish(response(second, origin + '/signed/second')));
  await fireEvent(images()[0], 'error');
  expect(urls()).toEqual([]);
  await act(async () => invalidateDiscoveryCaches());
  expect(urls()).toEqual([origin + '/signed/one/3']);
});

it.each(['object/sign', 'render/image/sign', 'render/image/public'])(
  'rechecks the private path for an existing %s URL and drops the earlier credential', async kind => {
    const input = `${origin}/storage/v1/${kind}/${ref}?token=old&width=70`;
    await render(<Avatar uri={input} name="Maya Chen" />);
    expect(requests).toHaveLength(1);
    expect(requests[0].urls[0]).toContain(ref);
    expect(JSON.stringify(requests)).not.toContain('token=');
    expect(urls()).toEqual([origin + '/signed/one/1']);
    expect(images()[0].props.cachePolicy).toBe('none');
    await act(async () => viewer(null));
    expect(urls()).toEqual([]);
  },
);

it.each(['header', 'avatar'])('does not let a late %s retry replace the current size or account', async kind => {
  const card = (width: number) => kind === 'header'
    ? <DisplayMediaImage uri={ref} width={160} height={140} thumbnailWidth={width} />
    : <AvatarImage uri={ref} size={40} thumbnailWidth={width} />;
  await render(card(480));
  const finish = pause();
  await fireEvent(images()[0], 'error');
  await screen.rerender(card(900));
  expect(urls()).toEqual([origin + '/signed/one/3']);
  await act(async () => finish(response(ref, origin + '/late-480')));
  expect(urls()).toEqual([origin + '/signed/one/3']);
  const second = pause();
  await fireEvent(images()[0], 'error');
  expect(requests.map(r => r.transform?.width)).toEqual([480, 480, 900, 900]);
  await act(async () => viewer('two'));
  await act(async () => second(response(ref, origin + '/late-one')));
  expect(urls()).toEqual([origin + '/signed/two/5']);
  expect(images()[0].props.cachePolicy).toBe('none');
  await act(async () => viewer(null));
  expect(urls()).toEqual([]);
});
