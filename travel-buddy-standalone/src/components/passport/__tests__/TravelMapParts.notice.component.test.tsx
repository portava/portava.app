/** A travel map that did not load can be read again where the page can do that. A closed one stays closed. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { MapSentinelView } from '../TravelMapParts.tsx';

it('offers another try when the map did not load', async () => {
  const again = jest.fn();
  await render(<MapSentinelView kind="load_failed" onRetry={again} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(again).toHaveBeenCalledTimes(1);
});

it('says what helps where the page cannot read it again', async () => {
  await render(<MapSentinelView kind="load_failed" />);
  expect(screen.getByText('Try again in a few minutes.')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it.each(['private', 'blocked', 'unavailable'] as const)('a map that is %s has no button', async kind => {
  await render(<MapSentinelView kind={kind} onRetry={jest.fn()} />);
  expect(screen.queryByRole('button')).toBeNull();
});
