/**
 * A finger needs 44 by 44 points. A button that is only an icon, or a box of a fixed size, is mostly drawn smaller, and
 * `hitSlop` makes up the rest without changing the look. This reads the sources and adds up what is written: the icon,
 * the padding, the border, a width, a height, a least size and the hitSlop.
 *
 * A hitSlop also counts outside the parent, on both systems, unless the parent cuts off what stands out of it
 * (`overflow`, a scrolling list). Where it meets another control the later one gets the touch, so it stops short of what
 * stands beside it, and a button that has no room for 44 is on the list below with the reason.
 *
 * Not seen: a button with words in it, a size or a hitSlop that is worked out or handed over, a size that the row or
 * the column gives, what a parent cuts off, and whether two of these areas meet. Nor is a finger measured: that takes a phone.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, functionAround, isTag, lastName, place, tagName, type Tag } from './appTree.ts';
import { sheetsOf, written, type Style } from './appStyles.ts';
import { avatar, dot, icon, layout, space } from '../../../theme/tokens.ts';

const ROOM = 44;
const PRESSED = /^(ImagePressable|Pressable|DraftDismiss|TouchableOpacity|TouchableHighlight)$/;
const TOKENS: Record<string, Record<string, number>> = { space, icon, iconToken: icon, avatar, dot };

/** `8`, `space.sm + 2`, `-space.xs`; `null` for what is not a number that stands here. */
function points(text: string | undefined): number | null {
  if (text === undefined) return null;
  const parts = text.replace(/\s/g, '').match(/^-?[\w.]+(?:[+-][\w.]+)*$/)?.[0].match(/[+-]?[\w.]+/g);
  let sum = 0;
  for (const part of parts ?? ['?']) {
    const [, sign, value] = /^([+-]?)(.*)$/.exec(part)!, [group, name] = value!.split('.');
    const n = /^\d/.test(value!) ? Number(value) : TOKENS[group!]?.[name ?? ''];
    if (n === undefined || Number.isNaN(n)) return null;
    sum += sign === '-' ? -n : n;
  }
  return sum;
}

export interface Small { key: string; what: string; w: number; h: number }

export function smallTargets(sources: Map<string, string>): Small[] {
  const found: Small[] = [];
  for (const [file, text] of sources) {
    if (!file.endsWith('.tsx') || file.endsWith('.web.tsx')) continue;
    const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX), sheets = sheetsOf(tree);
    const lucide = new Set([...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'lucide-react-native'/g)].flatMap(m => m[1]!.split(',').map(name => name.trim().split(/\s+as\s+/).pop()!)));
    /** `const { styles: s } = useTelegraphTheme(makeStyles)`: the sheet that `s` stands for in this function. */
    const themed: Array<{ name: string; make: string; scope: ts.Node }> = [];
    (function visit(n: ts.Node) {
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isCallExpression(n.initializer) && /^use\w*(Theme|Styles)$/.test(n.initializer.expression.getText()) && n.initializer.arguments[0] && ts.isIdentifier(n.initializer.arguments[0])) {
        const name = ts.isIdentifier(n.name) ? n.name.text : ts.isObjectBindingPattern(n.name) ? n.name.elements.find(e => (e.propertyName ?? e.name).getText() === 'styles')?.name.getText() : undefined;
        if (name) themed.push({ name, make: n.initializer.arguments[0].text, scope: functionAround(n) ?? tree });
      }
      ts.forEachChild(n, visit);
    })(tree);
    const sheet = (n: ts.PropertyAccessExpression): Style | undefined => {
      for (let p: ts.Node | undefined = n; p; p = p.parent) { const t = themed.find(t => t.scope === p && t.name === n.expression.getText()); if (t) return sheets.get(`${t.make}.${n.name.text}`); }
      return sheets.get(n.getText());
    };

    /** The style that always holds. `null` when a part that may hold a size cannot be read here. */
    function always(n: ts.Node | undefined, into: Style = {}): Style | null {
      if (!n) return into;
      if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n) || ts.isAsExpression(n)) return always(n.expression, into);
      if (ts.isArrowFunction(n)) return ts.isBlock(n.body) ? null : always(n.body, into);
      if (ts.isArrayLiteralExpression(n)) { for (const e of n.elements) if (!always(e, into)) return null; return into; }
      if (ts.isConditionalExpression(n) || ts.isBinaryExpression(n)) return into; // sometimes: colour mostly
      const own = ts.isObjectLiteralExpression(n) ? written(n) : ts.isPropertyAccessExpression(n) ? sheet(n) : undefined;
      return own ? Object.assign(into, own) : null;
    }
    function slop(n: Tag): { x: number; y: number } | null {
      const given = attribute(n, 'hitSlop')?.initializer; if (!given) return { x: 0, y: 0 };
      const e = ts.isJsxExpression(given) ? given.expression : undefined; if (!e) return null;
      if (e.getText() === 'layout.hitSlop') return { x: layout.hitSlop.left + layout.hitSlop.right, y: layout.hitSlop.top + layout.hitSlop.bottom };
      const named = ts.isIdentifier(e) ? constant(e.text) : e;
      if (named && ts.isObjectLiteralExpression(named)) {
        const sides = written(named), [l, r, t, b] = ['left', 'right', 'top', 'bottom'].map(k => (k in sides ? points(sides[k]) : 0));
        return l == null || r == null || t == null || b == null ? null : { x: l + r, y: t + b };
      }
      const all = points(named?.getText()); return all === null ? null : { x: 2 * all, y: 2 * all };
    }
    const constant = (name: string) => tree.statements.filter(ts.isVariableStatement).flatMap(s => [...s.declarationList.declarations]).find(d => d.name.getText() === name)?.initializer;
    /** The largest of the icons that can be all there is in it. */
    function iconIn(n: Tag): number | null {
      if (!ts.isJsxElement(n)) return null;
      const all: number[] = [];
      const read = (x: ts.Node): boolean => {
        if (ts.isJsxText(x)) return !x.text.trim();
        if (ts.isJsxExpression(x)) return !x.expression || read(x.expression);
        if (ts.isParenthesizedExpression(x)) return read(x.expression);
        if (ts.isConditionalExpression(x)) return read(x.whenTrue) && read(x.whenFalse);
        if (!isTag(x)) return false;
        if (lastName(x) === 'ActivityIndicator') return true;
        const size = attribute(x, 'size')?.initializer;
        if (!lucide.has(tagName(x)) && !/icon/i.test(lastName(x))) return false;
        const s = size ? points(ts.isJsxExpression(size) ? size.expression?.getText() : undefined) : lucide.has(tagName(x)) ? 24 : null;
        if (s !== null) all.push(s);
        return s !== null;
      };
      const drawn = n.children.filter(c => !(ts.isJsxText(c) && !c.text.trim()) && !(ts.isJsxExpression(c) && !c.expression));
      return drawn.length === 1 && read(drawn[0]!) && all.length ? Math.max(...all) : null;
    }

    (function visit(n: ts.Node) {
      if (isTag(n) && PRESSED.test(lastName(n)) && attribute(n, 'onPress') && !/false/.test(attribute(n, 'accessible')?.initializer?.getText() ?? '')) {
        const s = always(attribute(n, 'style')?.initializer), more = slop(n), inside = iconIn(n);
        const side = (size: string, least: string, ...pads: string[][]) => {
          if (!s) return null;
          const min = points(s[least]) ?? 0;
          if (size in s) { const fixed = points(s[size]); return fixed === null ? null : Math.max(fixed, min); }
          if (inside === null) return null;
          let sum = inside;
          for (const names of pads) { const set = names.find(k => k in s); const p = set ? points(s[set]) : 0; if (p === null) return null; sum += p; }
          return Math.max(sum + 2 * (points(s.borderWidth) ?? 0), min);
        };
        const w = side('width', 'minWidth', ['paddingLeft', 'paddingHorizontal', 'padding'], ['paddingRight', 'paddingHorizontal', 'padding']);
        const h = side('height', 'minHeight', ['paddingTop', 'paddingVertical', 'padding'], ['paddingBottom', 'paddingVertical', 'padding']);
        const grows = !!s && ('flex' in s || 'flexGrow' in s);
        if (more && w !== null && h !== null && !grows && (w + more.x < ROOM || h + more.y < ROOM)) {
          const label = attribute(n, 'accessibilityLabel')?.initializer?.getText().replace(/^\{|\}$|^["'`]|["'`]$/g, '').replace(/\s+/g, ' ') ?? '';
          found.push({ key: `${file} ${label}`, what: `${place({ tree, file } as never, n)} is ${w + more.x} by ${h + more.y} points with its hitSlop`, w: w + more.x, h: h + more.y });
        }
      }
      ts.forEachChild(n, visit);
    })(tree);
  }
  return found;
}

/** Buttons that stay smaller: how wide and high each one is with its hitSlop, and what is in the way. Another button with the same words, or a smaller one, is not excused. */
const NO_ROOM: Record<string, string> = {
  'src/components/DiscoveryWall.tsx `Share ${gem.name}`': '42x42: in a row of buttons, 4 apart',
  "src/components/DiscoveryWall.tsx reported ? 'Gem reported' : 'Report gem'": '42x42: in a row of buttons, 4 apart',
  'src/components/passport/PassportTabReorderSheet.tsx `Move ${TAB_LABELS[key]} right`': '38x52: between the left arrow and the grip, 6 from each',
  'src/features/media/components/MediaMapCanvas.tsx gemPinName(g)': '26x26: a pin on the map, with other pins around it',
  'app/messages/[id].tsx End-to-end encrypted. Tap to verify safety number.': '31x31: beside the name in the title of the chat, which is a button too; it is switched off',
  'src/components/PulseLiveCarousel.tsx `Go to event ${i + 1}`': '21x21: dots of 5 points, 5 apart; a swipe over the card does the same',
  'src/components/TrustScoreCard.tsx About the trust score': '32x32: in a line of 12 points, 4 above the score; no page shows this card',
};

const sizes = (body: string, before = '', styles = '') => smallTargets(new Map([['app/page.tsx',
  `import { X, Plus } from 'lucide-react-native';\n${before}\nexport function Page() { ${styles.includes('useTelegraphTheme') ? styles : ''} return ${body}; }\nconst s = StyleSheet.create({ box: { width: 30, height: 30 }, pad: { padding: 4 }, tall: { minHeight: 44, paddingHorizontal: space.md } });\nconst makeStyles = (p) => StyleSheet.create({ dismiss: { padding: 2 } });`]])).map(t => [t.w, t.h]);

test('an icon button that is smaller than 44 points with its hitSlop is found', () => {
  const close = (attributes: string) => sizes(`<Pressable onPress={go} ${attributes}><X size={20} /></Pressable>`);
  assert.deepEqual([close(''), close('hitSlop={8}'), close('hitSlop={11}'), close('hitSlop={layout.hitSlop}')], [[[20, 20]], [[36, 36]], [[42, 42]], [[32, 32]]]);
  assert.deepEqual(close('style={s.pad} hitSlop={{ top: 8, bottom: 8, left: 4, right: 20 }}'), [[52, 44]].filter(([w, h]) => w! < 44 || h! < 44));
  assert.deepEqual(close('style={s.pad} hitSlop={{ top: 8, bottom: 8, left: 4 }}'), [[32, 44]]);
  assert.deepEqual([close('style={s.box}'), close('style={[s.box, busy && s.off]}'), close('style={({ pressed }) => [s.box, pressed && s.off]}')], [[[30, 30]], [[30, 30]], [[30, 30]]]);
  assert.deepEqual(sizes('<DraftDismiss onPress={close} hitSlop={8}><X size={20} /></DraftDismiss>'), [[36, 36]]);
  assert.deepEqual(sizes('<TouchableOpacity onPress={go}>{open ? <X size={16} /> : <Plus size={18} />}</TouchableOpacity>'), [[18, 18]]);
  assert.deepEqual(sizes('<Pressable onPress={go} style={st.dismiss} hitSlop={10}><X size={13} /></Pressable>', '', 'const { styles: st } = useTelegraphTheme(makeStyles);'), [[37, 37]]);
});

test('one that reaches 44 points, has words in it or grows with its row is not reported', () => {
  const close = (attributes: string) => sizes(`<Pressable onPress={go} ${attributes}><X size={20} /></Pressable>`);
  assert.deepEqual([close('hitSlop={12}'), close('style={s.box} hitSlop={7}'), close('style={s.tall}'), close('style={{ flex: 1 }}')], [[], [], [], []]);
  assert.deepEqual(sizes('<Pressable onPress={go}><X size={20} /><Text>Close</Text></Pressable>'), []);
  assert.deepEqual(sizes('<View><X size={20} /></View>'), []);
});

test('no icon button of the app is smaller than 44 points without a reason', () => {
  const open = smallTargets(appSources()).filter(s => !(s.key in NO_ROOM));
  assert.deepEqual(open.map(s => `${s.what} (${s.key.slice(s.key.indexOf('.tsx') + 5)})`), [],
    'Make up the rest with hitSlop, as far as the next control lets you. If it does not, say what is in the way in NO_ROOM.');
});

test('each reason is still needed, and for the same buttons', () => {
  const found: Record<string, string[]> = {};
  for (const s of smallTargets(appSources())) (found[s.key] ??= []).push(`${s.w}x${s.h}`);
  assert.deepEqual(Object.keys(NO_ROOM).map(key => [key, (found[key] ?? []).join(' ')]), Object.entries(NO_ROOM).map(([key, reason]) => [key, reason.slice(0, reason.indexOf(':'))]));
});
