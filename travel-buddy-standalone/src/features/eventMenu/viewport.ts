type Box = { left: number; top: number; right: number; bottom: number };
export interface LayoutElement {
  getBoundingClientRect(): Box;
  readonly parentElement: LayoutElement | null;
}

// React Native's public host-node layout API returns viewport coordinates.
// Clip to every ancestor as well as the window (horizontal rails inside a
// vertical page). A detached node or an unmeasurable box supplies no evidence.
export function visibleInWindow(element: LayoutElement, width: number, height: number) {
  if (!element.parentElement) return false;
  let left = 0,
    top = 0,
    right = width,
    bottom = height;
  for (let node: LayoutElement | null = element; node; node = node.parentElement) {
    const box = node.getBoundingClientRect();
    left = Math.max(left, box.left);
    right = Math.min(right, box.right);
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
    if (!(right > left && bottom > top)) return false;
  }
  return true;
}
const checks = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
export function observeLayout(check: () => void) {
  checks.add(check);
  timer ??= setInterval(() => {
    for (const read of checks) read();
  }, 350);
  return () => {
    checks.delete(check);
    if (!checks.size) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

export interface NativeMeasurement {
  measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void;
}

export function measureNativeViewport(
  card: NativeMeasurement,
  scrollHosts: ReadonlyArray<() => NativeMeasurement | null>,
  width: number,
  height: number,
  changed: (visible: boolean) => void,
) {
  const nodes = [card, ...scrollHosts.map(getHost => getHost())];
  if (!scrollHosts.length || nodes.some(node => !node?.measureInWindow)) {
    changed(false);
    return;
  }
  let remaining = nodes.length;
  let left = 0, top = 0, right = width, bottom = height;
  for (const node of nodes) {
    node!.measureInWindow((x, y, w, h) => {
      left = Math.max(left, x);
      top = Math.max(top, y);
      right = Math.min(right, x + w);
      bottom = Math.min(bottom, y + h);
      if (--remaining === 0) changed(right > left && bottom > top);
    });
  }
}
