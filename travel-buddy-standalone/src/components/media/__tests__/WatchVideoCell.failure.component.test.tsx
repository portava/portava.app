/** A film of Watch that cannot be played says so at its first error, on a phone and in a browser, and is tried again later. */
import React from 'react';
import { Platform } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';

let mockStatus: (status: object) => void, mockError: (() => void) | undefined;
// NOTE: intentional exhaustive stub, there is no player in Jest. Its two ways of reporting an error are the point here.
jest.mock('expo-av', () => {
  const React = require('react'), { View } = require('react-native');
  const Video = React.forwardRef(({ onPlaybackStatusUpdate, onError }: any, ref: React.Ref<any>) => {
    mockStatus = onPlaybackStatusUpdate; mockError = onError;
    const ok = async () => {};
    React.useImperativeHandle(ref, () => ({ playAsync: ok, pauseAsync: ok, setStatusAsync: ok, setPositionAsync: ok }), []);
    return React.createElement(View, { testID: 'player' });
  });
  return { Video, ResizeMode: { COVER: 'cover', CONTAIN: 'contain' } };
});
import { WatchVideoCell } from '../WatchVideoCell.tsx';

const gone = jest.fn(), nothing = () => {};
const cell = (url = 'https://cdn.example.test/clip.mp4', open = true) => <WatchVideoCell id="v" videoUrl={url} posterUrl={null} isActive={open} isMuted onProgress={nothing} onUnavailable={gone} />;
const says = () => [screen.queryByText('Video unavailable') !== null, screen.queryByTestId('player') !== null, gone.mock.lastCall?.[0]];
const PLAYS = [false, true, false], UNAVAILABLE = [true, false, true];
const failsOnThePhone = () => act(async () => { mockStatus({ isLoaded: false, error: 'The file could not be opened' }); });
beforeEach(() => gone.mockClear());
afterEach(() => jest.restoreAllMocks());

it('says so at the first error: the player does not try by itself', async () => {
  await render(cell());
  expect(says()).toEqual(PLAYS);
  await failsOnThePhone();
  expect(says()).toEqual(UNAVAILABLE);
});

it('is tried again when somebody comes back to it, and at once with another film', async () => {
  const view = await render(cell());
  await failsOnThePhone();
  await view.rerender(cell(undefined, false));
  expect(says()).toEqual(UNAVAILABLE);
  await view.rerender(cell());
  expect(says()).toEqual(PLAYS);
  await failsOnThePhone();
  await view.rerender(cell('https://cdn.example.test/again.mp4'));
  expect(says()).toEqual(PLAYS);
});

it('hears it from the player itself in a browser, where the status says nothing of an error', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  await render(cell());
  await act(async () => { mockStatus({ isLoaded: false }); });
  expect(says()).toEqual(PLAYS);
  await act(async () => { mockError!(); mockStatus({ isLoaded: true, isPlaying: false, positionMillis: 0 }); });
  expect(says()).toEqual(UNAVAILABLE);
});

it('has nothing to play at all: it says that from the start', async () => {
  await render(cell('post-media/owner/clip.mov'));
  expect(says()).toEqual(UNAVAILABLE);
});
