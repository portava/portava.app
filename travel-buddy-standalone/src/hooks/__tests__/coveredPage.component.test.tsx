/**
 * A page can be drawn for the first time while another one is in front: a list that answers after the person
 * has left, or one that starts over because the viewer changed. Nothing tells such a page that it is covered,
 * so everything that plays, or belongs to the page in front, asks for itself.
 */
import * as React from 'react';
import { Text } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import { coverablePage } from '../../__fixtures__/coverablePage.tsx';
import { DarkPage } from '../../components/ui/DarkPage.tsx';
import { FrontStatusBar } from '../../components/ui/FrontStatusBar.tsx';
import { useScreenFocused } from '../useScreenFocused.ts';
import { useWatchPlayback } from '../useWatchPlayback.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: jest.requireActual('@react-navigation/core').useFocusEffect, // the stub enters at every mount, the real one only in front
}));
jest.mock('expo-status-bar', () => ({ StatusBar: ({ style }: { style: string }) => { const { Text: Clock } = jest.requireActual('react-native'); return <Clock>{`${style} clock`}</Clock>; } }));

const seen = () => screen.queryAllByText(/./).map((node) => String(node.props.children));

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
