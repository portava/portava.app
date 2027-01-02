/**
 * An uploaded video is stored as `post-media/…`, which no player can load. Watch gave it to its player as it was,
 * and said "Video unavailable" for every uploaded video. It is signed first now, as in the grid and the feed.
 * Everything between the cell and the network call is real here.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';

const MOV = 'post-media/d47c09d6-0000-4000-8000-00000000a001/1792727980484.mov';
const SIGNED = 'https://media.example.test/storage/v1/object/sign/post-media/clip.mov?token=t';
const HTTPS = 'https://cdn.example.test/clip.mp4';

const refuses = async (urls: string[]) => new Map(urls.map((u) => [u, u]));
const signs = async (urls: string[]) => new Map(urls.map((u) => [u, SIGNED]));
let mockAsked: string[][] = [], mockAnswer: (urls: string[]) => Promise<Map<string, string>> = signs;
// NOTE: intentional stub — the network call is the only stand-in. A reference that comes back unchanged is a refusal.
jest.mock('../../../lib/batchSignMedia.ts', () => ({
  ...jest.requireActual('../../../lib/batchSignMedia.ts'),
  batchSignUrls: (urls: string[]) => { mockAsked.push([...urls]); return mockAnswer(urls); },
}));
const mockPlayed: unknown[] = [];
// NOTE: intentional exhaustive stub, there is no player in Jest. What it is given is the point here.
jest.mock('expo-av', () => {
  const React = require('react'), { View } = require('react-native');
  const Video = React.forwardRef(({ source }: any, ref: React.Ref<any>) => {
    mockPlayed.push(source?.uri);
    const ok = async () => {};
    React.useImperativeHandle(ref, () => ({ playAsync: ok, pauseAsync: ok, setStatusAsync: ok, setPositionAsync: ok }), []);
    return React.createElement(View, { testID: 'player', accessibilityHint: source?.uri });
  });
  return { Video, ResizeMode: { COVER: 'cover', CONTAIN: 'contain' } };
});
import { WatchVideoCell } from '../WatchVideoCell.tsx';

const gone = jest.fn(), nothing = () => {};
const cell = (url: string, at: { open?: boolean; signAhead?: boolean } = {}) =>
  <WatchVideoCell id="v" videoUrl={url} posterUrl={null} isActive={at.open ?? true} signAhead={at.signAhead} isMuted onProgress={nothing} onUnavailable={gone} />;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const player = () => screen.queryByTestId('player')?.props.accessibilityHint ?? null;
const unavailable = () => screen.queryByText('Video unavailable') !== null;
beforeEach(() => { mockAsked = []; mockAnswer = signs; mockPlayed.length = 0; gone.mockClear(); });

it.each([['the stored reference', MOV], ['the address of the API relay', `/api/media/file/${MOV}`]])(
  '%s is signed first, and the player gets nothing but the signed address', async (_name, ref) => {
    let release!: () => void;
    mockAnswer = (urls) => new Promise((r) => { release = () => { void signs(urls).then(r); }; });
    await render(cell(ref));
    await settle();
    expect(mockAsked).toEqual([[MOV]]);
    expect([player(), unavailable(), gone.mock.lastCall?.[0]]).toEqual([null, false, false]);
    expect(screen.getByTestId('watch-video-resolving')).toBeTruthy();
    await act(async () => { release(); });
    await settle();
    expect(player()).toBe(SIGNED);
    expect(new Set(mockPlayed)).toEqual(new Set([SIGNED]));
  });

it('says "Video unavailable" when it gets no signature, and asks again when somebody comes back', async () => {
  mockAnswer = refuses;
  const view = await render(cell(MOV));
  await settle();
  expect([player(), unavailable(), gone.mock.lastCall?.[0]]).toEqual([null, true, true]);
  await view.rerender(cell(MOV, { open: false, signAhead: true }));
  await settle();
  expect(mockAsked).toHaveLength(1); // it does not ask over and over while it is out of sight
  mockAnswer = signs;
  await view.rerender(cell(MOV));
  await settle();
  expect([mockAsked.length, player(), unavailable()]).toEqual([2, SIGNED, false]);
});

it('asks again on the first arrival when the request made one swipe ahead got no signature, and only once', async () => {
  mockAnswer = refuses; // offline for a moment, while the video before it is still playing
  const view = await render(cell(MOV, { open: false, signAhead: true }));
  await settle();
  expect([mockAsked.length, player()]).toEqual([1, null]);
  mockAnswer = signs;
  await view.rerender(cell(MOV));
  await settle();
  expect([mockAsked.length, player(), unavailable(), gone.mock.lastCall?.[0]]).toEqual([2, SIGNED, false, false]);
});

it('does not ask over and over when the answer on arrival is a refusal too', async () => {
  mockAnswer = refuses;
  const view = await render(cell(MOV, { open: false, signAhead: true }));
  await settle();
  await view.rerender(cell(MOV));
  for (let i = 0; i < 5; i += 1) await settle();
  expect([mockAsked.length, player(), unavailable()]).toEqual([2, null, true]);
});

it('asks one swipe ahead, and not for a video that is further away', async () => {
  const view = await render(cell(MOV, { open: false }));
  await settle();
  expect([mockAsked, player(), unavailable()]).toEqual([[], null, false]);
  await view.rerender(cell(MOV, { open: false, signAhead: true }));
  await settle();
  expect([mockAsked, player()]).toEqual([[[MOV]], SIGNED]);
});

it('plays an address that needs no signature as it is', async () => {
  await render(cell(HTTPS));
  await settle();
  expect([mockAsked, player()]).toEqual([[], HTTPS]);
});
