import React from 'react';
import { act, render } from '@testing-library/react-native';
import { PlaceCrowdWarning } from '../PlaceCrowdWarning.tsx';

describe('venue crowd warning', () => {
  beforeEach(() => { jest.useFakeTimers(); jest.setSystemTime(new Date('2026-12-03T15:00:00Z')); });
  afterEach(() => { jest.useRealTimers(); });

  it('shows a current warning and removes it exactly at expiry', async () => {
    const view = await render(<PlaceCrowdWarning validUntil="2026-12-03T15:00:02Z" />);
    expect(view.getByRole('alert')).toHaveTextContent('Unsafe crowding reported at this place.');
    await act(async () => { jest.advanceTimersByTime(1999); });
    expect(view.getByRole('alert')).toBeTruthy();
    await act(async () => { jest.advanceTimersByTime(1); });
    expect(view.queryByRole('alert')).toBeNull();
  });

  it('replaces the old timer when the warning is renewed and respects withdrawal', async () => {
    const view = await render(<PlaceCrowdWarning validUntil="2026-12-03T15:00:02Z" />);
    await view.rerender(<PlaceCrowdWarning validUntil="2026-12-03T15:00:10Z" />);
    await act(async () => { jest.advanceTimersByTime(2000); });
    expect(view.getByRole('alert')).toBeTruthy();
    await view.rerender(<PlaceCrowdWarning validUntil={null} />);
    expect(view.queryByRole('alert')).toBeNull();
  });

  it('reports an unreadable source without reusing an old warning', async () => {
    const view = await render(<PlaceCrowdWarning validUntil="2026-12-03T15:00:10Z" unavailable />);
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.getByText('Current crowd conditions could not be checked.')).toBeTruthy();
  });

  it.each([undefined, '', 'invalid', NaN, Infinity, '2026-12-03T14:59:59Z'])('omits an absent or expired warning (%s)', async (validUntil) => {
    const view = await render(<PlaceCrowdWarning validUntil={validUntil} />);
    expect(view.queryByRole('alert')).toBeNull();
  });
});
