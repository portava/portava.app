import { act, renderHook } from '@testing-library/react-native';
import type { LayoutChangeEvent, ScrollView } from 'react-native';
import { useTripPlanFocus } from '../useTripPlanFocus.ts';

it('waits for the requested trip layout and handles each Plan link once', async () => {
  const scrollTo = jest.fn();
  const scroll = { current: { scrollTo } as unknown as ScrollView };
  const layout = (y: number) => ({ nativeEvent: { layout: { y } } } as LayoutChangeEvent);
  const screen = await renderHook(({ id, focus }: { id: string; focus: string }) => useTripPlanFocus(id, focus, scroll),
    { initialProps: { id: 'first', focus: 'plan' } });
  expect(scrollTo).not.toHaveBeenCalled();
  await act(async () => screen.result.current.measurePlan(layout(500)));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 484, animated: true });
  await act(async () => screen.result.current.measurePlan(layout(540)));
  await screen.rerender({ id: 'next', focus: 'plan' });
  expect(scrollTo).toHaveBeenCalledTimes(1);
  await act(async () => screen.result.current.measurePlan(layout(10)));
  expect(scrollTo).toHaveBeenLastCalledWith({ y: 0, animated: true });
  await screen.rerender({ id: 'next', focus: '' });
  await screen.rerender({ id: 'next', focus: 'plan' });
  expect(scrollTo).toHaveBeenCalledTimes(3);
});
