/** D35-2 — the controls under a card that was not sent, on a narrow phone and with a screen reader. */
import React from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { FailedCardControls } from '../FailedCardControls.tsx';

it('both controls wrap, are at least 44 points, have a name, and act', async () => {
  const onRetry = jest.fn(), onCancelPending = jest.fn();
  await render(<FailedCardControls sendFailure={{ kind: 'rate_limited', retryAfterSeconds: 200 }} onRetry={onRetry} onCancelPending={onCancelPending} textStyle={{ fontSize: 10 }} />);
  const retry = screen.getByRole('button', { name: 'Not sent. Sending too fast · try again in about 4 min' });
  const stop = screen.getByRole('button', { name: 'Stop retrying this message' });
  for (const control of [retry, stop]) {
    const style = StyleSheet.flatten(control.props.style);
    expect(style.minHeight).toBeGreaterThanOrEqual(44);
    expect(style.minWidth).toBeGreaterThanOrEqual(44);
  }
  expect(StyleSheet.flatten((screen.toJSON() as any).props.style)).toMatchObject({ flexDirection: 'row', flexWrap: 'wrap' });
  await fireEvent.press(retry); await fireEvent.press(stop);
  expect([onRetry.mock.calls.length, onCancelPending.mock.calls.length]).toEqual([1, 1]);
});

it('without a stated cause the name asks for another try, and a missing action draws no control', async () => {
  await render(<FailedCardControls onRetry={jest.fn()} textStyle={null} />);
  expect(screen.getByRole('button', { name: 'Not sent. Try again' })).toBeTruthy();
  expect(screen.queryByText('Stop retrying')).toBeNull();
});

// The thread screen does not mount under jest, so its use of the component is held at the source.
it('the thread screen draws them above the time and actions, not in the same row', () => {
  const screenSource = readFileSync(join(__dirname, '../../../../../app/messages/[id].tsx'), 'utf8');
  const metadata = screenSource.slice(screenSource.indexOf('const metadata ='), screenSource.indexOf('const linked ='));
  expect(metadata.indexOf('<FailedCardControls ')).toBeGreaterThan(-1);
  expect(metadata.indexOf('<FailedCardControls ')).toBeLessThan(metadata.indexOf("flexDirection: 'row'"));
  expect(metadata).not.toContain('Stop retrying');
});
