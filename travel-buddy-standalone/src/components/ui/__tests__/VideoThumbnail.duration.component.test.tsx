/** On iOS the still of a video is one element: what is drawn in it is read only when the element itself says it. */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import { VideoThumbnail } from '../VideoThumbnail.tsx';

// NOTE: exhaustive — only the picture is replaced; expo-image needs the native module.
jest.mock('expo-image', () => ({ Image: () => null }));

it.each([['in a card that takes the tap itself', undefined], ['as a button', jest.fn()]] as const)('says how long the video is, %s', async (_where, onPress) => {
  const view = await render(<VideoThumbnail posterUri={null} duration={32} onPress={onPress} />);
  expect(screen.getByText('0:32')).toBeTruthy();
  expect(screen.getByLabelText('Play video').props.accessibilityValue).toEqual({ text: '0:32' });
  await view.rerender(<VideoThumbnail posterUri={null} onPress={onPress} />);
  expect(screen.getByLabelText('Play video').props.accessibilityValue).toEqual({ text: '' });
});
