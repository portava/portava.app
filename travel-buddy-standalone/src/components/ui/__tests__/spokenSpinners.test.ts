/**
 * React Native's spinner is no accessibility element of its own on iOS: a label on it is spoken only when it is
 * `accessible` too. (TalkBack finds it by the label.) Inside a control, or in anything else that is one element for a
 * screen reader, it is not spoken at all: there the control says that it is busy, and `accessible` would only make a
 * second stop of it on Android.
 * The same goes for a view with a name of its own that holds nothing to read: a spinner, bars, an icon, a coloured dot.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp, upwards, type Tag } from './appTree.ts';

const PRESSED = /^(ImagePressable|Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|TouchableNativeFeedback|RectButton|BorderlessButton)$/;
const yes = (n: Tag, name: string) => { const a = attribute(n, name); return !!a && !/^\{false\}$/.test(a.initializer?.getText() ?? ''); };
const no = (n: Tag, name: string) => !!attribute(n, name) && !yes(n, name);
/** One element for a screen reader, with all that is in it. */
const oneElement = (n: Tag) => yes(n, 'accessible') || PRESSED.test(lastName(n)) && !no(n, 'accessible');

/** What can be in a view without a word: React Native's own boxes and spinner, and the icons and shapes of the two packages. */
const BOX = /^(View|ActivityIndicator|Svg|Icon)$/;
/** A view that says its name nowhere on iOS, and may: `file name` and why. */
const MAY_BE_SILENT: Record<string, string> = {
  'src/components/passport/PassportStampCollection.tsx `${meta.label} stamp`': 'drawn in the button of the stamp, whose name says it',
  'src/components/media/FeedAutoplayVideo.tsx Playing without sound. Tap the video to open it full screen.': 'mostly drawn in the button that opens the video, where it would be a second stop',
  'src/features/media/components/CurrentPictureBadge.tsx `${strength} current picture`': 'the words beside the bars say the same',
  'src/components/passport/PassportTabReorderSheet.tsx `Drag to reorder ${TAB_LABELS[key]}`': 'a drag; the two arrow buttons beside it do the same',
};

export function silentViews(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const [file, text] of sources) {
    if (!file.endsWith('.tsx') || file.endsWith('.web.tsx')) continue;
    const icons = new Set([...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(?:lucide-react-native|react-native-svg)'/g)].flatMap(m => m[1]!.split(',').map(name => name.trim().split(/\s+as\s+/).pop()!)));
    const source = app.load(file);
    const speaks = (n: ts.Node): boolean => ts.isJsxText(n) && !!n.text.trim() || ts.isIdentifier(n) && /^(children|body|content)$/.test(n.text) || isTag(n) && !BOX.test(lastName(n)) && !icons.has(lastName(n)) || !!ts.forEachChild(n, c => speaks(c) || undefined);
    (function visit(n: ts.Node) {
      const label = isTag(n) && lastName(n) === 'View' ? attribute(n, 'accessibilityLabel') : undefined;
      if (label && isTag(n) && !yes(n, 'accessible') && !upwards(n).slice(1).some(p => isTag(p) && oneElement(p)) && !(ts.isJsxElement(n) && n.children.some(speaks))
        && !(`${file} ${label.initializer!.getText().replace(/^\{|\}$|^"|"$/g, '')}` in MAY_BE_SILENT)) found.push(`${place(source, n)} has a name that iOS does not speak: make it accessible`);
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

export function silentSpinners(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && lastName(n) === 'ActivityIndicator') {
        const inside = upwards(n).slice(1).some(p => isTag(p) && oneElement(p)), named = !!attribute(n, 'accessibilityLabel') || !!attribute(n, 'aria-label');
        if (named && !inside && !yes(n, 'accessible')) found.push(`${place(source, n)} has a name that iOS does not speak: make it accessible`);
        if (inside && yes(n, 'accessible')) found.push(`${place(source, n)} is a second stop in a control: leave accessible off`);
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

const page = (jsx: string) => silentSpinners(new Map([['app/page.tsx', `export default () => ${jsx};`]])).length;

test('a spinner with a name that iOS does not speak is found', () => {
  assert.deepEqual([
    '<ActivityIndicator accessibilityLabel="Loading" />', '<ActivityIndicator accessible={false} accessibilityLabel="Loading" />',
    '<View><ActivityIndicator accessibilityLabel="Loading" /></View>', '<Pressable accessible={false}><ActivityIndicator accessibilityLabel="Loading" /></Pressable>',
    '<Pressable><ActivityIndicator accessible accessibilityLabel="Loading" /></Pressable>',
  ].map(page), [1, 1, 1, 1, 1]);
});

test('one that is spoken, one without a name and one inside a control are not', () => {
  assert.deepEqual([
    '<ActivityIndicator accessible accessibilityLabel="Loading" />', '<ActivityIndicator />',
    '<Pressable><ActivityIndicator accessibilityLabel="Loading" /></Pressable>', '<View accessible accessibilityLabel="Loading"><ActivityIndicator /></View>',
  ].map(page), [0, 0, 0, 0]);
});

test('a view with a name and nothing to read in it is found, and one with a text or a button in it is not', () => {
  const of = (jsx: string) => silentViews(new Map([['app/page.tsx', `import { Eye as Sight } from 'lucide-react-native'; export default () => ${jsx};`]])).length;
  assert.deepEqual([of('<View accessibilityLabel="Loading"><ActivityIndicator /></View>'), of('<View accessibilityLabel="Halfway"><View style={dot} /></View>'), of('<View accessibilityLabel="Seen"><Sight size={8} /></View>'), of('<View accessibilityLabel={name}>{bars.map(bar => <View key={bar} />)}</View>')], [1, 1, 1, 1]);
  assert.deepEqual([of('<View accessible accessibilityLabel="Loading"><ActivityIndicator /></View>'), of('<View accessibilityLabel="Stops"><Text>Two</Text></View>'), of('<View accessibilityLabel="Stops">{stops.map(stop => <Stop key={stop} />)}</View>'), of('<Pressable><View accessibilityLabel="Seen"><Sight /></View></Pressable>'), of('<View><Sight /></View>')], [0, 0, 0, 0, 0]);
});

test('every named view of the app that holds nothing to read is spoken on iOS', () => {
  assert.deepEqual(silentViews(appSources()), []);
});

test('every named spinner of the app is spoken on iOS', () => {
  assert.deepEqual(silentSpinners(appSources()), []);
});
