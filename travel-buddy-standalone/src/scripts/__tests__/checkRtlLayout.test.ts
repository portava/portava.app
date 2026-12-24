/**
 * check:rtl-layout over a small app of its own: green as it stands, and red for each thing it promises to catch.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/check-rtl-layout.mjs');
const BASELINE = 'scripts/RTL_LAYOUT_BASELINE.json';
let check: (root: string) => { problems: string[] };
let update: (root: string) => void;
before(async () => { ({ check, update } = await import(pathToFileURL(SCRIPT).href)); });

const made: string[] = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const GOOD: Record<string, string> = {
  'src/components/icons/directional.tsx': "import { ArrowLeft as LeftArrow } from 'lucide-react-native';\nexport const ArrowLeft = RTL ? RightArrow : LeftArrow;\n",
  'src/i18n/direction.ts': 'export const scrolledFromStart = (s) => s.contentOffset.x;\n',
  'app/trip.tsx': [
    "import { Bell } from 'lucide-react-native'; import { ArrowLeft } from '../src/components/icons/directional.tsx';",
    'const s = StyleSheet.create({ row: { marginStart: 4 }, fill: { left: 0, right: 0 }, left: { flex: 1 } });',
    'export const Trip = () => <View hitSlop={{ left: 9, right: 4 }} style={{ paddingLeft: insets.left, paddingRight: insets.right }}><ArrowLeft /></View>;',
    "export const words = { left: 'Left the group', right: 'Right' };",
  ].join('\n'),
};
function app(changes: Record<string, string> = {}): string {
  const root = mkdtempSync(path.join(tmpdir(), 'rtl-'));
  made.push(root);
  for (const [file, text] of Object.entries({ ...GOOD, ...changes })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}
const problemsOf = (code: string) => check(app({ 'app/new.tsx': code })).problems.join('\n');
const sheet = (style: string) => `const s = StyleSheet.create({ box: { ${style} } });`;

describe('check:rtl-layout', () => {
  it('is content with an app that mirrors, and with what only looks like a side style', () => {
    assert.deepEqual(check(app()).problems, []);
  });

  it('fails on a style that names a side, wherever the style is written', () => {
    assert.match(problemsOf(sheet('marginLeft: 4')), /app\/new\.tsx: 1 of kind "side", 0 allowed\n\s+line 1 {2}marginLeft → marginStart/);
    for (const code of [
      sheet('left: 0, right: 12'), 'const a = <View style={[s.a, { right: 3 }]} />;', 'const a = <List contentContainerStyle={{ paddingRight: 8 }} />;',
      'const pin: ViewStyle = { left };', 'const at = (x: number): ViewStyle => ({ left: x });', 'const a = useAnimatedStyle(() => ({ left: x.value }));',
      sheet("borderLeftWidth: 3, borderLeftColor: 'red'"), sheet('borderBottomRightRadius: 4'),
    ]) assert.match(problemsOf(code), /kind "side"/, code);
  });

  it('fails on a direction icon that would point the wrong way', () => {
    assert.match(problemsOf("import { Bell, ArrowLeft as Back } from 'lucide-react-native';"), /kind "icon".*ArrowLeft as Back/s);
    assert.match(problemsOf('const a = <Ionicons name="chevron-forward" size={3} />;'), /kind "icon".*chevron-forward/s);
  });

  it('fails on arithmetic with a sideways scroll position', () => {
    assert.match(problemsOf('const page = Math.round(e.nativeEvent.contentOffset.x / width);'), /kind "scroll"/);
    assert.match(problemsOf('const { x } = event.contentOffset;'), /kind "scroll"/);
    assert.equal(problemsOf('const down = e.nativeEvent.contentOffset.y;'), '');
  });

  it('takes a reason for an exception, and does not take one without a reason', () => {
    assert.equal(problemsOf('const a = <View style={{ left: x /* rtl-ok: on the photo */ }} />;'), '');
    assert.equal(problemsOf("// rtl-ok: a turn on the route\nimport { ArrowLeft } from 'lucide-react-native';"), '');
    assert.match(problemsOf('const a = <View style={{ left: x /* rtl-ok */ }} />;'), /rtl-ok needs its reason/);
    assert.match(problemsOf(`${sheet('left: 3')} // rtl-ok:`), /kind "side"/);
  });

  it('lets a file keep what it had, never more, and asks to record less', () => {
    const allowed = (n: number) => ({ [BASELINE]: JSON.stringify({ files: { 'app/new.tsx': { side: n } } }) });
    const two = { 'app/new.tsx': sheet('left: 1, marginRight: 2') };
    assert.deepEqual(check(app({ ...two, ...allowed(2) })).problems, []);
    assert.match(check(app({ ...two, ...allowed(1) })).problems.join(), /2 of kind "side", 1 allowed/);
    assert.match(check(app({ ...two, ...allowed(3) })).problems.join(), /2 of kind "side" left of 3/);

    const cleaned = app({ ...two, ...allowed(3) }); update(cleaned);
    assert.deepEqual(JSON.parse(readFileSync(path.join(cleaned, BASELINE), 'utf8')).files, { 'app/new.tsx': { side: 2 } });
    assert.throws(() => update(app({ ...two, ...allowed(1) })), /only shrinks/);
  });
});
