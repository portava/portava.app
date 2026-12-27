/** The corner buttons of a video: none may lie on another, or the lower one can't be tapped. */
import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { SharedVideoPlayer } from '../SharedVideoPlayer.tsx';

jest.mock('../../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../../context/SessionContext.tsx'), useSession: () => ({ userId: '11111111-1111-4111-8111-111111111111', isAuthed: true }) }));
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  return new Proxy(actual, { get: (target, key) => key === 'AppState' ? { currentState: 'active', addEventListener: () => ({ remove: () => {} }) } : Reflect.get(target, key) });
});
jest.mock('expo-av', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { Video: React.forwardRef((props: object, _ref: unknown) => <View {...props} />), ResizeMode: { COVER: 'cover', CONTAIN: 'contain' } };
});

it('a signed-in viewer can reach full screen beside the AI audio button', async () => {
  await render(<SharedVideoPlayer uri="https://cdn.example/a.mp4" />);
  const full = StyleSheet.flatten(screen.getByLabelText('View video full screen').props.style);
  const audio = StyleSheet.flatten(screen.getByLabelText('Manage AI audio permission').props.style);
  expect(full.top + full.height).toBeLessThanOrEqual(audio.top);
});
