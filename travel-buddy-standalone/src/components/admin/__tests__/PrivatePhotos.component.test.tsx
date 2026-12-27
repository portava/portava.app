/**
 * What an administrator sees of a story, highlight, memory or shared moment: photos, videos, the words beside them, and
 * what stays closed. The photos of a report, a review and an appeal are tested with their pages (app/admin/__tests__).
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PrivatePhotos } from '../PrivatePhotos.tsx';
import { openedPage } from '../../../services/reportsAdmin.ts';

// The picture as it is asked for.
jest.mock('expo-image', () => ({ Image: (props: object) => jest.requireActual('react').createElement(jest.requireActual('react-native').View, props) }));
const mockPause = jest.fn(async () => {});
// NOTE: intentionally exhaustive — expo-av needs the native player. What it is given and whether it is paused is what counts.
jest.mock('expo-av', () => {
  const R = require('react'); const { View } = require('react-native');
  const Video = R.forwardRef((props: object, ref: unknown) => {
    R.useImperativeHandle(ref, () => ({ pauseAsync: mockPause }));
    return R.createElement(View, props);
  });
  return { Video, ResizeMode: { CONTAIN: 'contain' } };
});

const url = (name: string) => `https://storage.test/${name}?token=t`;
const ok = (name: string, words: string | null = null) => ({ state: 'ok', url: url(name), words });
const load = jest.fn();
/** As the server sends it, read by the real service. */
const answer = (body: object) => load.mockResolvedValueOnce(openedPage.parse({ photos: [], videos: [], more: false, ...body }));
const show = async () => { await render(<PrivatePhotos of="content" noun="memory" id="r1" count={null} load={load} />); await open(); };
const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
const open = () => press('Show photos and videos of this memory');
const pictures = () => screen.queryAllByRole('image').map((p) => [p.props.accessibilityLabel, p.props.source]);
const playing = () => screen.queryAllByTestId(/^content-video-/).map((p) => p.props.source.uri);
const fails = (testID: string) => act(async () => { fireEvent(screen.getByTestId(testID), 'error', { nativeEvent: { error: '400' } }); });

beforeEach(() => { load.mockReset(); mockPause.mockClear(); });

it('names every photo and video by its own number, with its words below', async () => {
  answer({ photos: [ok('1.jpg', 'the bridge'), ok('2.jpg')], videos: [ok('1.mp4', 'the boats'), ok('2.mp4')] });
  await show();
  expect(pictures()).toEqual([['Photo 1 of 2 of this memory', url('1.jpg')], ['Photo 2 of 2 of this memory', url('2.jpg')]]);
  expect(screen.getByTestId('content-photo-0').props.cachePolicy).toBe('none'); // it does not stay on the device
  for (const words of ['“the bridge”', '“the boats”', 'Play video 1 of 2 of this memory', 'Play video 2 of 2 of this memory']) expect(screen.getByText(words)).toBeTruthy();
});

it('loads a video only when it is asked for, one at a time, with the controls of the phone', async () => {
  answer({ videos: [ok('1.mp4'), ok('2.mp4')] });
  await show();
  expect(playing()).toEqual([]);
  await press('Play video 1 of 2 of this memory');
  expect(playing()).toEqual([url('1.mp4')]);
  expect(screen.getByTestId('content-video-0').props).toMatchObject({ useNativeControls: true, shouldPlay: true, accessibilityLabel: 'Video 1 of 2 of this memory' });
  await press('Play video 2 of 2 of this memory');
  expect(playing()).toEqual([url('2.mp4')]);
  await press('Hide photos and videos of this memory');
  expect(playing()).toEqual([]);
});

it('keeps a private video closed when given a public bucket address and still plays a signed video', async () => {
  const path = 'post-media/fixture/clip.mp4';
  const signed = url('storage/v1/object/sign/' + path);
  answer({ videos: [
    { state: 'ok', url: 'https://storage.test/storage/v1/object/public/' + path },
    { state: 'ok', url: signed },
  ] });
  await show();
  expect(screen.queryByTestId('content-play-0')).toBeNull();
  expect(screen.getByText('This video could not be loaded. Hide and show them to try again.')).toBeTruthy();
  expect(playing()).toEqual([]);
  await press('Play video 2 of 2 of this memory');
  expect(playing()).toEqual([signed]);
});

it('a video does not go on when the page is left', async () => {
  const listeners: ((state: string) => void)[] = [], real = AppState.addEventListener;
  AppState.addEventListener = ((_: string, heard: (state: string) => void) => { listeners.push(heard); return { remove: () => {} }; }) as never;
  try {
    answer({ videos: [ok('1.mp4')] });
    await show();
    await press('Play video of this memory');
    expect(mockPause).not.toHaveBeenCalled();
    await act(async () => { for (const heard of listeners) heard('background'); });
    expect(mockPause).toHaveBeenCalledTimes(1);
  } finally { AppState.addEventListener = real; }
});

it.each([
  ['hidden', 'photo', 'This photo is not shown to others, so it stays closed here too.'],
  ['hidden', 'video', 'This video is not shown to others, so it stays closed here too.'],
  ['gone', 'video', 'This video no longer exists.'],
  ['unavailable', 'photo', 'This photo could not be read right now. Try again.'],
  ['not_opened', 'photo', 'This is not a photo the person who shows it uploaded, so it is not opened here.'],
])('%s (%s) says so, and the others are shown', async (state, kind, words) => {
  answer({ photos: [ok('1.jpg'), ...(kind === 'photo' ? [{ state, words: null }] : [])], videos: kind === 'video' ? [{ state, words: null }] : [] });
  await show();
  expect(screen.getByText(words)).toBeTruthy();
  expect([pictures().length, screen.queryAllByRole('button', { name: /^Play/ }).length]).toEqual([1, 0]);
});

it('a damaged photo takes only itself, and addresses that have run out are asked for anew', async () => {
  answer({ photos: [ok('1.jpg'), ok('2.jpg')] });
  await show();
  await fails('content-photo-0');
  expect([pictures().map(([name]) => name), screen.queryByText('This photo could not be loaded. Hide and show them to try again.') !== null]).toEqual([['Photo 2 of 2 of this memory'], true]);
  await fails('content-photo-1');
  expect([pictures(), screen.getByRole('alert').props.children]).toEqual([[], 'The photos and videos could not be loaded. Try again.']);
  answer({ photos: [ok('3.jpg')] });
  await open();
  expect([load.mock.calls.length, pictures(), screen.queryByRole('alert')]).toEqual([2, [['Photo of this memory', url('3.jpg')]], null]);
});

it('a video that cannot be played says so', async () => {
  answer({ photos: [ok('1.jpg')], videos: [ok('1.mp4')] });
  await show();
  await press('Play video of this memory');
  await fails('content-video-1');
  expect([playing(), pictures().length, screen.queryByText('This video could not be loaded. Hide and show them to try again.') !== null]).toEqual([[], 1, true]);
});

it('one that shows nothing says so, and one with more than are sent does too', async () => {
  answer({});
  await show();
  expect(screen.getByText('There is no photo or video to show.')).toBeTruthy();
  await press('Hide photos and videos of this memory');
  answer({ photos: [ok('1.jpg'), ok('2.jpg')], more: true });
  await open();
  expect(screen.getByText('There are more. Only 2 are shown here.')).toBeTruthy();
});

it('an older server, which sends photos only, is still understood', () => {
  expect(openedPage.parse({ photos: [{ state: 'ok', url: url('1.jpg') }] })).toEqual({ media: [{ state: 'ok', url: url('1.jpg'), video: false }], more: false });
});

it.each(['http://storage.test/1.jpg', 'javascript:alert(1)', 'file:///etc/hosts'])('an address like %s is never opened', (bad) => {
  for (const list of ['photos', 'videos']) expect(openedPage.safeParse({ photos: [], [list]: [{ state: 'ok', url: bad, words: null }] }).success).toBe(false);
});
