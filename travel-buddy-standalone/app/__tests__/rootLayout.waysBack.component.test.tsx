/**
 * Getting out of a page again.
 *
 * iOS shows every page that is opened above a sheet as another sheet: a strip stays free on top, the swipe from the
 * left edge does nothing, and a page with the native header has not even a back button there. The library decides it
 * from the options of the root Stack, so the first part draws the Stack's own options in the library's real native
 * stack and reads what the phone is told. The second part reads which pages open another one while they stay.
 */
import { swipeBack } from '../../src/components/__tests__/iphoneSwipeBack.ts';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import React from 'react';
import ts from 'typescript';
import { act, render, screen } from '@testing-library/react-native';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { APP_ROOT, rootStack, type Options } from './rootStack.ts';

const { screenOptions, screens } = rootStack();

describe('what the phone is told', () => {
  const nav = createNavigationContainerRef<any>();
  const Stack = createNativeStackNavigator<any>();
  /** Without the values that are no literals, such as a colour. */
  const plain = (options: Options = {}) => Object.fromEntries(Object.entries(options).filter(([, value]) => typeof value !== 'object'));
  const page = (name: string, options?: object) => <Stack.Screen name={name} options={{ ...plain(screens.get(name)), ...options }}>{() => null}</Stack.Screen>;
  const drawn = (type: RegExp) => screen.container.queryAll(el => typeof el.type === 'string' && type.test(el.type)).map(el => el.props);
  /** The page in front, among those that carry a route. */
  const front = () => drawn(/^RNS(Modal)?Screen$/).filter(p => p.screenId).at(-1)!;
  /** RNSScreenStack.mm: a swipe only takes away a page that was pushed, and only with the gesture on. */
  const swipes = () => front().stackPresentation === 'push' && front().gestureEnabled !== false;

  async function open(...names: string[]) {
    await render(
      <NavigationContainer ref={nav}>
        <Stack.Navigator screenOptions={plain(screenOptions)}>
          {page('(tabs)')}{page('notifications')}{page('create')}{page('create-ai')}{page('post/[id]')}
          {page('roam/calendar', { title: 'Saved outings', headerShown: true })}
        </Stack.Navigator>
      </NavigationContainer>,
    );
    for (const name of names) await act(async () => { nav.navigate(name); });
  }

  it('the page a notice opens is a full page, and the swipe leads back to the notices', async () => {
    await open('notifications', 'post/[id]');
    expect(front()).toMatchObject({ screenId: expect.stringMatching(/^post/), stackPresentation: 'push' });
    expect(swipes()).toBe(true);
    await swipeBack('post/[id]');
    expect(nav.getCurrentRoute()?.name).toBe('notifications');
    expect(swipes()).toBe(true);
  });

  it('so is the page the composer opens; the composer itself stays under a finger', async () => {
    await open('create');
    expect(front().stackPresentation).toBe('push');
    expect(swipes()).toBe(false);
    await act(async () => { nav.navigate('create-ai'); });
    expect(swipes()).toBe(true);
  });

  it('the native back button says Back, not the name of the page below', async () => {
    await open('roam/calendar');
    const bars = drawn(/^RNSScreenStackHeaderConfig$/);
    expect(bars.map(bar => bar.title)).toEqual(['(tabs)', 'Saved outings']);
    // RNSScreenStackHeaderConfig.mm: without a text of its own the button takes the title of the page below.
    expect(bars.at(-1)!.backTitle || bars.at(-2)!.title).toBe('Back');
  });
});

describe('a page shown as a sheet opens no other page above itself', () => {
  /** What a sheet opens all the same, and why it is right that this is a sheet too. */
  const RIGHT_AS_A_SHEET: Record<string, string> = {
    "intel/quick-signal: '/intel/moment'": 'a small capture sheet of its own, with its own X',
    "intel/quick-signal: '/intel/trail'": 'a small capture sheet of its own, with its own X',
    'media/add-gem: c.route': 'the gem that is there already. It has its own Back, and the half-filled form must stay below it; the form cannot be a page, because the Media tab shows behind it',
  };
  const sheets = [...screens].filter(([, { presentation }]) => presentation && presentation !== 'card').map(([name]) => name);

  const file = (path: string) => ['', '.tsx', '.ts', '/index.tsx', '/index.ts'].map(end => path + end).find(p => existsSync(p) && statSync(p).isFile());
  const read = (path: string) => ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

  /** Every place that opens a page, in the files a page is made of. `replace` puts one in its place, that is no page above. */
  function opens(start: string): string[] {
    const found: string[] = [], files = [start], seen = new Set(files);
    for (const path of files) {
      const tree = read(path);
      const follow = (spec: string) => {
        const next = spec.startsWith('.') ? file(join(dirname(path), spec)) : spec.startsWith('@/') ? file(join(APP_ROOT, spec.slice(2))) : undefined;
        if (next && !seen.has(next)) { seen.add(next); files.push(next); }
      };
      (function visit(n: ts.Node) {
        if (ts.isImportDeclaration(n) && !n.importClause?.isTypeOnly || ts.isExportDeclaration(n) && n.moduleSpecifier && !n.isTypeOnly) follow((n.moduleSpecifier as ts.StringLiteral).text);
        if (ts.isCallExpression(n)) {
          const to = n.arguments[0];
          if (/^(require|import)$/.test(n.expression.getText()) && to && ts.isStringLiteral(to)) follow(to.text);
          if (/\b(router|navigation|nav)\.(push|navigate)$/.test(n.expression.getText()) && to) {
            const where = ts.isObjectLiteralExpression(to) ? to.properties.find(p => p.name?.getText() === 'pathname') : undefined;
            found.push((where && ts.isPropertyAssignment(where) ? where.initializer : to).getText().replace(/ as \w+$/, ''));
          }
        }
        if (ts.isJsxAttribute(n) && n.name.getText() === 'href' && n.parent.parent.tagName.getText() === 'Link') found.push(n.initializer!.getText());
        ts.forEachChild(n, visit);
      })(tree);
    }
    return found;
  }

  it('reads real pages (not vacuous)', () => {
    expect(sheets).toEqual(expect.arrayContaining(['safety-number', 'media/add-gem']));
    expect(opens(join(APP_ROOT, 'app/create.tsx'))).toContain("'/create-ai'");
  });

  it('but the ones that are right', () => {
    const found = sheets.flatMap(name => opens(file(join(APP_ROOT, 'app', name))!).map(to => `${name}: ${to}`));
    expect(found.sort()).toEqual(Object.keys(RIGHT_AS_A_SHEET).sort());
    for (const name of ['intel/moment', 'intel/trail']) expect(sheets).toContain(name);
  });

  it('and no page asks for "card": above a sheet it would lie below it, out of sight', () => {
    expect([...screens].filter(([, options]) => options.presentation === 'card')).toEqual([]);
  });

  it('only the root Stack says how a page is shown', () => {
    const elsewhere: string[] = [];
    (function walk(dir: string) {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== '__tests__') walk(path); }
        else if (/\.tsx?$/.test(path) && /\bpresentation:\s*['"](?!card)(\w*[mM]odal|\w+Sheet)['"]/.test(readFileSync(path, 'utf8'))) elsewhere.push(relative(APP_ROOT, path));
      }
    })(join(APP_ROOT, 'app'));
    expect(elsewhere).toEqual(['app/_layout.tsx']);
  });
});
