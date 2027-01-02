// Must load before the app: records each mounted button so scripts can press it with exact timing.
import React from 'react';
const RN = require('react-native'); const Real = RN.Pressable;
const live = new Map<string, { on: () => void }[]>();
const textOf = (n: any): string => n == null || typeof n === 'boolean' ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : textOf(n.props?.children);
const Wrapped = React.forwardRef((p: any, ref: any) => {
  const label = p.accessibilityLabel ?? (typeof p.children === 'function' ? '' : textOf(p.children));
  const entry = React.useRef({ on: () => {} }).current;
  entry.on = () => { if (!p.disabled) p.onPress?.({ stopPropagation() {} }); };
  React.useEffect(() => { if (!label) return; const l = live.get(label) ?? []; l.push(entry); live.set(label, l); return () => { l.splice(l.indexOf(entry), 1); }; }, [label]);
  return <Real ref={ref} {...p} />;
});
Object.defineProperty(RN, 'Pressable', { configurable: true, get: () => Wrapped });
export function run(steps: [number, string | (() => void)][]) {
  let at = 0;
  for (const [gap, step] of steps) { at += gap; setTimeout(() => {
    if (typeof step === 'function') return step();
    const e = live.get(step)?.at(-1); console.log(`QA ${e ? 'press' : 'MISSING'} ${step}`); e?.on();
  }, at); }
}
