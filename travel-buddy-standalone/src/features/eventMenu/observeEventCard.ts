import { Dimensions } from 'react-native';
import { observeLayout, visibleInWindow, measureNativeViewport, type NativeMeasurement, type LayoutElement } from './viewport.ts';

export function observeEventCard(element: Element, changed: (visible: boolean) => void,
  scrollHosts: ReadonlyArray<() => NativeMeasurement | null> = [],
) {
  if (typeof IntersectionObserver !== 'undefined') {
    let observer: IntersectionObserver | undefined;
    try {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.target !== element) continue;
            // A zero-area target can report ratio 1 on the web.
            const box = entry.intersectionRect;
            changed(entry.isIntersecting && entry.intersectionRatio > 0
              && (!box || (box.width > 0 && box.height > 0)));
          }
        },
        // An edge touch can intersect with zero area. Also observe entry into view.
        { threshold: [0, Number.EPSILON] },
      );
      observer.observe(element);
      return () => observer?.disconnect();
    } catch {
      // A native host can expose the observer globally before host-node
      // observation is supported. Use the measured scroll viewports below.
      observer?.disconnect();
    }
  }
  // Some native runtimes expose host-node geometry without the observer.
  if (typeof element.getBoundingClientRect === 'function' && 'parentElement' in element) {
    return observeLayout(() => {
      const { width, height } = Dimensions.get('window');
      changed(visibleInWindow(element as unknown as LayoutElement, width, height));
    });
  }
  const native = element as unknown as NativeMeasurement;
  if (typeof native.measureInWindow === 'function') {
    let generation = 0;
    const stop = observeLayout(sample => {
      const measurement = ++generation;
      const { width, height } = Dimensions.get('window');
      measureNativeViewport(native, scrollHosts, width, height, visible => {
        if (measurement === generation) changed(visible);
      }, sample);
    });
    return () => { generation++; stop(); };
  }
  return () => {};
}
