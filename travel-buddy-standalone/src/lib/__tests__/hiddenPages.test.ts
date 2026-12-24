/**
 * Pages that are not in front stay mounted, and they are not frozen.
 *
 * Freezing (`freezeOnBlur` of React Navigation, done by react-freeze) lets a hidden page wait in a
 * Suspense boundary that never gets ready. React 19.1 keeps a retry for every page that waits like
 * that, in one of four slots. When a change reaches only some of them, each retry wakes the next
 * one, and React commits for ever. Timers and the answers of the server then get no turn: the page
 * in front keeps its loading wheel, a tap may still change the page but nothing loads on it, and
 * mostly only a restart helps. In the finished app it was enough to open each of the five tabs
 * once. A browser never froze its pages, so it never showed this.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..', '..', '..');

test('no page of the app is frozen while another one is in front', () => {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!/\.tsx?$/.test(entry.name)) continue;
      for (const [what] of readFileSync(path, 'utf8').matchAll(/freezeOnBlur\s*[:=](?!\s*false\b)[^,}\n]*|\benableFreeze\s*\(|from ['"]react-freeze['"]/g)) found.push(`${path.slice(root.length + 1)}: ${what.trim()}`);
    }
  };
  walk(join(root, 'app')); walk(join(root, 'src'));
  assert.deepEqual(found, []);
});

// If this one fails after an update of React, the fault is gone there, and freezing may come back.
test('the reason still holds: with two frozen pages, a change never comes to an end', async () => {
  let commits = 0;
  Object.assign(globalThis, { __REACT_DEVTOOLS_GLOBAL_HOOK__: {
    supportsFiber: true, renderers: new Map(), inject: () => 1, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, setStrictMode() {}, onCommitFiberRoot() { commits++; },
  } });
  const React = (await import('react')).default, { create } = (await import('react-test-renderer')).default, { Freeze } = await import('react-freeze');
  const h = React.createElement, pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
  // Two navigators, each with a page in front and a hidden one, as the tabs and the pages above them.
  let change = () => {};
  const Navigator = React.memo(({ first, freeze }: { first?: boolean; freeze: boolean }) => {
    const [, again] = React.useState(0);
    if (first) change = () => again((n: number) => n + 1);
    return h('navigator', null, h(Freeze, { freeze: false } as never, h('page')), h(Freeze, { freeze } as never, h('page')));
  });
  const commitsPerChange = async (freeze: boolean) => {
    const drawn = create(h(React.Fragment, null, h(Navigator, { freeze, first: true }), h(Navigator, { freeze })), { unstable_isConcurrent: true } as never);
    await pause(30);
    const seen: number[] = [];
    for (let i = 0; i < 8 && !seen.some((n) => n > 20); i++) { commits = 0; change(); await pause(40); seen.push(commits); }
    await pause(40); commits = 0; await pause(40); // nobody changes anything now
    const still = commits; drawn.unmount(); await pause(20);
    return { seen, still };
  };
  assert.deepEqual(await commitsPerChange(false), { seen: Array(8).fill(1), still: 0 }, 'pages that are not frozen');
  const { seen, still } = await commitsPerChange(true);
  assert.ok(still > 0, `React came to an end each time (${seen.join(', ')} commits): hidden pages may be frozen again`);
});
