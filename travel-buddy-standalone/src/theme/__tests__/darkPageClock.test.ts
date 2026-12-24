/**
 * The clock, the battery and the signal are drawn by the phone over the top of the page. The app asks for dark
 * ones (app/_layout.tsx), so a page whose top is dark has to ask for light ones, or they cannot be read there:
 * `<DarkPage>`, or `<FrontStatusBar style="light" />` inside the dark part.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', '..', '..');
const DARK = String.raw`(?:color\.(?:ink|deep)\b|'#0A1628'|'rgba\(0,0,0,)`;

/** The dark parts at the top of a page: one that begins under the clock, or the ground of the whole page. */
function darkTops(source: string): string[] {
  const styles = [...source.matchAll(new RegExp(String.raw`^ *(\w+): *\{([^{}]*backgroundColor: *${DARK}[^{}]*)\}`, 'gm'))];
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
      if (!/<DarkPage |<(?:Front)?StatusBar style="light"/.test(source)) forgotten.push(`${path.slice(root.length + 1)} (${tops.join(', ')})`);
    }
  };
  walk(join(root, 'app'));
  assert.ok(pages.length >= 25, `it finds the dark pages: ${pages.length}`);
  assert.deepEqual(forgotten, []);
});
