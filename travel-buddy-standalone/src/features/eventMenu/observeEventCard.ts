import { Dimensions } from 'react-native';
import { observeLayout, visibleInWindow, measureNativeViewport, type NativeMeasurement, type LayoutElement } from './viewport.ts';

export function observeEventCard(element: Element, changed: (visible: boolean) => void,
  scrollHosts: ReadonlyArray<() => NativeMeasurement | null> = [],
) {
  if (typeof IntersectionObserver !== 'undefined') {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.target === element) changed(entry.isIntersecting && entry.intersectionRatio > 0);
      },
      // An edge touch can intersect with zero area. Observe the first
      // positive ratio as well so the subsequent entry is delivered.
      { threshold: [0, Number.EPSILON] },
    );
    try {
      observer.observe(element);
      return () => observer.disconnect();
    } catch {
      // A native host can expose the observer globally before host-node
      // observation is supported. Use the measured scroll viewports below.
      observer.disconnect();
    }
  }
  // Some native runtimes expose host-node geometry without the observer.
  if (typeof element.getBoundingClientRect === 'function') {
    return observeLayout(() => {
      const { width, height } = Dimensions.get('window');
      changed(visibleInWindow(element as unknown as LayoutElement, width, height));
    });
  }
  const native = element as unknown as NativeMeasurement;
  if (typeof native.measureInWindow === 'function') {
    let generation = 0;
    const stop = observeLayout(() => {
      const measurement = ++generation;
      const { width, height } = Dimensions.get('window');
      measureNativeViewport(native, scrollHosts, width, height, visible => {
        if (measurement === generation) changed(visible);
      });
    });
    return () => { generation++; stop(); };
  }
  return () => {};
}
