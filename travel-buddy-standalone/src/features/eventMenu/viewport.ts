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
    let box: Box;
    try {
      box = node.getBoundingClientRect();
    } catch {
      // A detached row must not prevent other rows from being sampled.
      return false;
    }
    if (![box.left, box.right, box.top, box.bottom].every(Number.isFinite)) return false;
    left = Math.max(left, box.left);
    right = Math.min(right, box.right);
    top = Math.max(top, box.top);
    bottom = Math.min(bottom, box.bottom);
    if (!(right > left && bottom > top)) return false;
  }
  return true;
}
type MeasurementCallback = Parameters<NativeMeasurement['measureInWindow']>[0];
type Sample = Map<NativeMeasurement, {
  listeners: MeasurementCallback[];
  result: Parameters<MeasurementCallback> | undefined;
}>;
type Check = (sample: Sample) => void;
const checks = new Set<Check>();
let timer: ReturnType<typeof setInterval> | undefined;
export function observeLayout(check: Check) {
  checks.add(check);
  timer ??= setInterval(() => {
    // Each interval starts fresh. Only identical native hosts share a reading.
    const sample: Sample = new Map();
    for (const read of checks) read(sample);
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

function measureOnce(node: NativeMeasurement, receive: MeasurementCallback, sample: Sample) {
  const known = sample.get(node);
  if (known) {
    if (known.result) receive(...known.result);
    else known.listeners.push(receive);
    return;
  }
  const reading = { listeners: [receive], result: undefined as Parameters<MeasurementCallback> | undefined };
  sample.set(node, reading);
  const complete: MeasurementCallback = (...bounds) => {
    if (reading.result) return;
    reading.result = bounds.every(Number.isFinite) ? bounds : [0, 0, 0, 0];
    for (const listener of reading.listeners.splice(0)) listener(...reading.result);
  };
  try {
    node.measureInWindow(complete);
  } catch (error) {
    if (reading.result) throw error;
    // A detached native element can reject measurement during a scroll.
    complete(0, 0, 0, 0);
  }
}

export function measureNativeViewport(
  card: NativeMeasurement,
  scrollHosts: ReadonlyArray<() => NativeMeasurement | null>,
  width: number,
  height: number,
  changed: (visible: boolean) => void,
  sample: Sample = new Map(),
) {
  const nodes = [card, ...scrollHosts.map(getHost => getHost())];
  if (!scrollHosts.length || nodes.some(node => !node?.measureInWindow)) {
    changed(false);
    return;
  }
  let remaining = nodes.length;
  let left = 0, top = 0, right = width, bottom = height;
  for (const node of nodes) {
    measureOnce(node!, (x, y, w, h) => {
      left = Math.max(left, x);
      top = Math.max(top, y);
      right = Math.min(right, x + w);
      bottom = Math.min(bottom, y + h);
      if (--remaining === 0) changed(right > left && bottom > top);
    }, sample);
  }
}
