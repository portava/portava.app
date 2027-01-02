/**
 * LensStateView: what a lens of the media world says when it has nothing to show, or could not be read.
 */
import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LensStateView } from '../components/LensStateView.tsx';

/** Every rotation that a word stands in. */
const leaning = (node: any): string[] => {
  const found: string[] = [];
  for (let n = node; n; n = n.parent) {
    const transform = StyleSheet.flatten(n.props?.style)?.transform;
    if (Array.isArray(transform)) for (const step of transform) if (step.rotate) found.push(String(step.rotate));
  }
  return found;
};

it('stands straight below the headline of the page, which has the one word that hangs', async () => {
  const again = jest.fn();
  await render(<LensStateView inline status="error" title="Could not load places" message="Check your connection." onRetry={again} />);
  const heading = screen.getByRole('header', { name: 'Could not load places' });
  expect(leaning(heading)).toEqual([]);
  expect(screen.getByText('Check your connection.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
  expect(again).toHaveBeenCalledTimes(1);
});

it('offers nothing to press when there is nothing to read again', async () => {
  await render(<LensStateView inline status="empty" title="Nothing here yet" message="Be the first." />);
  expect(screen.getByRole('header', { name: 'Nothing here yet' })).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});
