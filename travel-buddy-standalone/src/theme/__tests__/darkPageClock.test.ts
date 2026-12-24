/**
 * The clock, the battery and the signal are drawn by the phone over the top of the page. The app asks for dark
 * ones (app/_layout.tsx), so a page whose top is dark has to ask for light ones, or they cannot be read there:
 * `<DarkPage>`, or `<FrontStatusBar style="light" />` inside the dark part. Where the dark part scrolls away with the
 * page, the light clock would end up on the light rest of it: there `<DarkTop />` keeps the ground under it dark.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', '..', '..');

/** Whether black signs cannot be read on this colour of a style (WCAG: less than 4.5 to 1). */
function isDark(value: string): boolean {
  if (/^(?:color\.(?:ink|deep)$|'rgba\(0,0,0,)/.test(value)) return true;
  const hex = /^'#([0-9A-Fa-f]{6})'$/.exec(value)?.[1];
  if (!hex) return false;
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return (0.2126 * r! + 0.7152 * g! + 0.0722 * b! + 0.05) / 0.05 < 4.5;
}

/** Whether one of these dark parts, which begin under the clock, lies inside a part that scrolls. */
function scrollsAway(source: string, tops: string[]): boolean {
  return tops.some((name) => [...source.matchAll(new RegExp(String.raw`<\w+ style=\{\[?\w+\.${name}\b[^\n>]*paddingTop: insets\.top`, 'g'))]
    .some(({ index }) => source.slice(0, index).split(/<ScrollView\b/).length > source.slice(0, index).split('</ScrollView>').length));
}

/** The dark parts at the top of a page: one that begins under the clock, or the ground of the whole page. */
function darkTops(source: string): string[] {
  const styles = [...source.matchAll(/^ *(\w+): *\{([^{}]*backgroundColor: *('[^'\n]*'|[\w.]+)[^{}]*)\}/gm)].filter((style) => isDark(style[3]!));
  return styles.filter(([, name, rules]) => new RegExp(String.raw`<\w+ style=\{\[?\w+\.${name}\b[^\n>]*paddingTop: insets\.top`).test(source)
    || (/flex: *1\b/.test(rules!) && new RegExp(String.raw`return \(\n *<(?:SafeAreaView|View|DarkPage) style=\{\[?\w+\.${name}\b`).test(source))).map(([, name]) => name!);
}

test('every page with a dark top asks for a light clock', () => {
  const pages: string[] = [], forgotten: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '__tests__') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!entry.name.endsWith('.tsx') || entry.name.startsWith('_')) continue;
      const source = readFileSync(path, 'utf8'), tops = darkTops(source);
      if (!tops.length) continue;
      pages.push(path);
      const asks = scrollsAway(source, tops) ? /<DarkTop \/>/ : /<DarkPage |<(?:Front)?StatusBar style="light"/;
      if (!asks.test(source)) forgotten.push(`${path.slice(root.length + 1)} (${tops.join(', ')})`);
    }
  };
  walk(join(root, 'app'));
  assert.ok(pages.length >= 25, `it finds the dark pages: ${pages.length}`);
  assert.deepEqual(forgotten, []);
});
