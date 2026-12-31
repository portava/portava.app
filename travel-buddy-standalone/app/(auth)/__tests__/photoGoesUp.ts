import { fireEvent, type render } from '@testing-library/react-native';

/** Says how tall the photograph at the head of a page is (300), and moves the page: `inList` is any words of the list. */
export async function photoIsThere(ui: Awaited<ReturnType<typeof render>>) {
  for (const box of ui.container.queryAll(el => typeof el.props.onLayout === 'function')) {
    await fireEvent(box, 'layout', { persist: () => {}, nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 300 } } });
  }
}
export const moveTo = (inList: Parameters<typeof fireEvent.scroll>[0], y: number) => fireEvent.scroll(inList, { nativeEvent: { contentOffset: { x: 0, y } } });
