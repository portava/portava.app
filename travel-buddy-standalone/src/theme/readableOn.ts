import { color } from './tokens.ts';

type Rgb = [number, number, number];

/** #rgb, #rrggbb, #rrggbbaa or rgb[a](); a see-through colour is taken as it looks on paper. */
function solid(value: string): Rgb | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim())?.[1];
  const digits = hex?.length === 3 ? [...hex].map(d => d + d).join('') : hex;
  const parts = digits ? digits.match(/../g)!.map(pair => parseInt(pair, 16)) : /^rgba?\(([^)]+)\)$/i.exec(value.trim())?.[1].split(',').map(Number);
  if (!parts || parts.length < 3 || parts.some(Number.isNaN)) return null;
  const alpha = parts.length < 4 ? 1 : digits ? parts[3] / 255 : parts[3];
  const paper = alpha < 1 ? solid(color.paper)! : [0, 0, 0];
  return [0, 1, 2].map(i => parts[i] * alpha + paper[i] * (1 - alpha)) as Rgb;
}
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map(part => { const c = part / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** WCAG contrast of two colours, or null when one of them cannot be read. */
export function contrastOf(a: string, b: string): number | null {
  const [x, y] = [solid(a), solid(b)];
  if (!x || !y) return null;
  const [light, dark] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (light + 0.05) / (dark + 0.05);
}
/** Paper or ink, whichever reads better on this ground. */
export function readableOn(ground: string): string {
  return (contrastOf(color.paper, ground) ?? 0) > (contrastOf(color.ink, ground) ?? 1) ? color.paper : color.ink;
}
