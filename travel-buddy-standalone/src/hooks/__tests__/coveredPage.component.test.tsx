/**
 * A page can be drawn for the first time while another one is in front: a list that answers after the person
 * has left, or one that starts over because the viewer changed. It can also be left while it is drawn for the
 * first time, before anything of it listens. Nothing tells such a page that it is covered, so everything that
 * plays, or belongs to the page in front, asks for itself.
 */
import * as React from 'react';
import { AppState, Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { coverablePage } from '../../__fixtures__/coverablePage.tsx';
import { DarkPage } from '../../components/ui/DarkPage.tsx';
import { FrontStatusBar } from '../../components/ui/FrontStatusBar.tsx';
import { useScreenFocused } from '../useScreenFocused.ts';
import { useWatchPlayback } from '../useWatchPlayback.ts';

jest.mock('expo-router', () => {
  const { useCallback, useEffect, useState } = jest.requireActual('react');
  const { useFocusEffect } = jest.requireActual('@react-navigation/core');
  return {
    ...jest.requireActual('expo-router'),
    // The stub enters at every mount. The original enters only in front, and it knows its page one draw after the first.
    useFocusEffect: (effect: () => void | (() => void)) => {
      const [known, setKnown] = useState(false);
      useEffect(() => { setKnown(true); }, []);
      useFocusEffect(useCallback(() => (known ? effect() : undefined), [known, effect]));
    },
  };
});
jest.mock('expo-status-bar', () => ({ StatusBar: ({ style }: { style: string }) => { const { Text: Clock } = jest.requireActual('react-native'); return <Clock>{`${style} clock`}</Clock>; } }));

const seen = () => screen.queryAllByText(/./).map((node) => String(node.props.children));
/** Another page comes to the front as soon as this one is drawn, before anything of it listens. */
const LeftAtOnce = ({ leave }: { leave: () => void }) => { React.useLayoutEffect(leave, [leave]); return null; };

it('a page first drawn behind another one knows it, and knows when it comes to the front', async () => {
  const Says = () => <Text>{useScreenFocused() ? 'in front' : 'covered'}</Text>;
  const { Page, front } = coverablePage(false);
  await render(<Page><Says /></Page>);
  expect(seen()).toEqual(['covered']);
  await act(async () => { front(true); });
  expect(seen()).toEqual(['in front']);
  await act(async () => { front(false); });
  expect(seen()).toEqual(['covered']);
});

it('the light clock is there only while its dark page is in front', async () => {
  const { Page, front } = coverablePage();
  await render(<Page><FrontStatusBar style="light" /></Page>);
  expect(seen()).toEqual(['light clock']);
  await act(async () => { front(false); });
  expect(seen()).toEqual([]);
  await act(async () => { front(true); });
  expect(seen()).toEqual(['light clock']);
});

it('a page on a dark ground brings its light clock, and takes it away when another page is in front', async () => {
  const { Page, front } = coverablePage();
  await render(<Page><DarkPage testID="ground" edges={['top']}><Text>a gem</Text></DarkPage></Page>);
  expect(seen()).toEqual(['light clock', 'a gem']);
  expect(screen.getByTestId('ground').props.edges).toMatchObject({ top: 'additive', bottom: 'off' });
  await act(async () => { front(false); });
  expect(seen()).toEqual(['a gem']);
});

it('a feed first drawn behind another page starts no video, and plays once its page is in front', async () => {
  const video = { current: { playAsync: jest.fn(async () => {}), pauseAsync: jest.fn(async () => {}) } };
  let feed!: ReturnType<typeof useWatchPlayback>;
  const Feed = () => { feed = useWatchPlayback(); return <Text>{feed.playbackEligible ? 'may play' : 'waits'}</Text>; };
  const { Page, front } = coverablePage(false);
  await render(<Page><Feed /></Page>);
  await act(async () => { feed.registerRef('a', video as never); feed.setActiveId('a'); });
  expect(seen()).toEqual(['waits']);
  expect(video.current.playAsync).not.toHaveBeenCalled();
  await act(async () => { front(true); });
  expect(seen()).toEqual(['may play']);
  expect(video.current.playAsync).toHaveBeenCalledTimes(1);
  await act(async () => { front(false); });
  expect(seen()).toEqual(['waits']);
  expect(video.current.pauseAsync).toHaveBeenCalledTimes(1);
});

it('a page left while it is drawn for the first time knows it', async () => {
  const Says = () => <Text>{useScreenFocused() ? 'in front' : 'covered'}</Text>;
  const { Page, front } = coverablePage();
  const leave = () => front(false);
  await render(<Page><Says /><LeftAtOnce leave={leave} /></Page>);
  expect(seen()).toEqual(['covered']);
  await act(async () => { front(true); });
  expect(seen()).toEqual(['in front']);
});

it('a feed left while it is drawn for the first time stays silent, also after the app was away', async () => {
  const told = new Set<(state: string) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_event: string, tell: (state: string) => void) => {
    told.add(tell);
    return { remove: () => { told.delete(tell); } };
  }) as never);
  const app = (state: string) => act(async () => { told.forEach((tell) => tell(state)); });
  const video = { current: { playAsync: jest.fn(async () => {}), pauseAsync: jest.fn(async () => {}) } };
  let feed!: ReturnType<typeof useWatchPlayback>;
  const Feed = () => { feed = useWatchPlayback(); return <Text>{feed.playbackEligible ? 'may play' : 'waits'}</Text>; };
  const { Page, front } = coverablePage();
  const leave = () => front(false);
  await render(<Page><Feed /><LeftAtOnce leave={leave} /></Page>);
  await act(async () => { feed.registerRef('a', video as never); feed.setActiveId('a'); });
  expect(seen()).toEqual(['waits']);
  await app('inactive');
  await app('active');
  expect(seen()).toEqual(['waits']);
  expect(video.current.playAsync).not.toHaveBeenCalled();
  await act(async () => { front(true); });
  expect(seen()).toEqual(['may play']);
  expect(video.current.playAsync).toHaveBeenCalledTimes(1);
});
