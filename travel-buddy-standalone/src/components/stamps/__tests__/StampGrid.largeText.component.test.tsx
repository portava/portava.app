import React from 'react';
import { useWindowDimensions } from 'react-native';
import { render, screen, fireEvent } from '@testing-library/react-native';
import { PassportScrollView } from '../../passport/PassportScrollView.tsx';
import { StampGrid } from '../StampGrid.tsx';
import { mapStamp } from '../../../services/passportStampMappers.ts';

const mockColumns = jest.fn();
// Observe the real FlatList configuration while retaining its real rendering.
jest.mock('react-native', () => {
  const actual = jest.requireActual('react-native');
  const React = require('react');
  return Object.defineProperties(Object.create(actual), {
    useWindowDimensions: { value: jest.fn() },
    FlatList: { value: React.forwardRef((props: Record<string, unknown>, ref: unknown) => { mockColumns(props.numColumns); return React.createElement(actual.FlatList, { ...props, ref }); }) },
  });
});

const stamps = ['First Step', 'Trip Planner', 'First Post', 'First Postcard'].map((name, i) => mapStamp({
  id: `stamp-${i}`, stamp_type: 'plan', title_override: name, earned_at: '2026-10-22T12:00:00Z',
}));

it('reflows larger text into fewer columns without losing stamps or press targets', async () => {
  const dimensions = jest.mocked(useWindowDimensions);
  dimensions.mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  const onStampPress = jest.fn();
  const grid = () => <StampGrid stamps={stamps} loading={false} error={null} isOwner={false} onRetry={() => {}} onStampPress={onStampPress} emptyTitle="No stamps" emptySub="" />;
  const view = await render(grid());
  expect(mockColumns).toHaveBeenLastCalledWith(3);
  dimensions.mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 2 });
  await view.rerender(grid());
  expect(mockColumns).toHaveBeenLastCalledWith(2);
  await fireEvent.press(screen.getAllByText('First Postcard')[0]);
  expect(onStampPress).toHaveBeenCalledWith(stamps[3]);
  dimensions.mockReturnValue({ width: 320, height: 844, scale: 3, fontScale: 3 });
  await view.rerender(grid());
  expect(mockColumns).toHaveBeenLastCalledWith(1);
  expect(screen.getAllByText(/^(First Step|Trip Planner|First Post|First Postcard)$/)).toHaveLength(8);
});

it('renders only the first rows, then arms and retires paging with the last card', async () => {
  const dimensions = jest.mocked(useWindowDimensions);
  dimensions.mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  const endMeasured = { current: false };
  const items = Array.from({ length: 120 }, (_, i) => mapStamp({
    id: 'item-' + i, stamp_type: 'plan', title_override: 'Trip ' + i, earned_at: '2026-10-22T12:00:00Z',
  }));
  const onStampPress = jest.fn();
  const page = (count: number) => (
    <PassportScrollView testID="stamps-page">
      <StampGrid stamps={items.slice(0, count)} loading={false} error={null} isOwner
        onRetry={() => {}} onStampPress={onStampPress} endMeasured={endMeasured} emptyTitle="Empty" emptySub="" />
    </PassportScrollView>
  );
  const measureEnd = () => fireEvent(screen.getByTestId('stamps-page-end'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 180 } },
  });
  const ui = await render(page(120));
  expect(screen.getByTestId('stamps-page')).toBeTruthy();
  expect(screen.getAllByText('Trip 11').length).toBeGreaterThan(0);
  expect(screen.queryAllByText('Trip 119')).toHaveLength(0);
  expect(endMeasured.current).toBe(false);
  await ui.rerender(page(4));
  expect(endMeasured.current).toBe(false);
  const staleLayout = screen.getByTestId('stamps-page-end').props.onLayout;
  await measureEnd();
  expect(endMeasured.current).toBe(true);
  await fireEvent.press(screen.getAllByText('Trip 3')[0]);
  expect(onStampPress).toHaveBeenCalledWith(items[3]);
  await ui.rerender(page(120));
  staleLayout();
  expect(endMeasured.current).toBe(false);
  dimensions.mockReturnValue({ width: 320, height: 844, scale: 3, fontScale: 3 });
  await ui.rerender(page(5));
  expect(endMeasured.current).toBe(false);
  await ui.rerender(page(4));
  expect(endMeasured.current).toBe(false);
  await measureEnd();
  expect(endMeasured.current).toBe(true);
  await ui.unmount();
  expect(endMeasured.current).toBe(false);
});

it('tells the owner in words that a stamp was revoked, and nobody else', async () => {
  jest.mocked(useWindowDimensions).mockReturnValue({ width: 390, height: 844, scale: 3, fontScale: 1 });
  const revoked = mapStamp({ id: 'gone', stamp_type: 'plan', title_override: 'First Step', earned_at: '2026-10-22T12:00:00Z', is_revoked: true });
  const grid = (isOwner: boolean) => <StampGrid stamps={[revoked, stamps[1]]} loading={false} error={null} isOwner={isOwner} onRetry={() => {}} onStampPress={() => {}} emptyTitle="No stamps" emptySub="" />;
  const view = await render(grid(true));
  expect(screen.getAllByText('Revoked')).toHaveLength(1);
  await view.rerender(grid(false));
  expect(screen.queryByText('Revoked')).toBeNull();
});
