/**
 * React Native's spinner is no accessibility element of its own on iOS: a label on it is spoken only when it is
 * `accessible` too. (TalkBack finds it by the label.) Inside a control, or in anything else that is one element for a
 * screen reader, it is not spoken at all: there the control says that it is busy, and `accessible` would only make a
 * second stop of it on Android.
 * The same goes for a view with a name of its own that holds nothing to read: a spinner, bars, an icon, a coloured dot.
 * And for a picture, a drawing, an icon or a video of a package. (The app's own CachedImage and DisplayMediaImage are
 * `accessible` when they have a name.) One that is drawn in controls as well as by itself is `accessible` on iOS only.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp, tagName, upwards, type Tag } from './appTree.ts';

const PRESSED = /^(ImagePressable|Pressable|DraftDismiss|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|TouchableNativeFeedback|RectButton|BorderlessButton)$/;
const yes = (n: Tag, name: string) => { const a = attribute(n, name); return !!a && !/^\{false\}$/.test(a.initializer?.getText() ?? ''); };
const no = (n: Tag, name: string) => !!attribute(n, name) && !yes(n, name);
/** One element for a screen reader, with all that is in it. */
const oneElement = (n: Tag) => yes(n, 'accessible') || PRESSED.test(lastName(n)) && !no(n, 'accessible');

/** What can be in a view without a word: React Native's own boxes and spinner, and the icons and shapes of the two packages. */
const BOX = /^(View|ActivityIndicator|Svg|Icon)$/;
const PICTURE = /^(Image|Svg|Video)$/;
/** A view or a picture that says its name nowhere on iOS, and may: `file name` and why. */
const MAY_BE_SILENT: Record<string, string> = {
  'src/components/passport/PassportStampCollection.tsx `${meta.label} stamp`': 'drawn in the button of the stamp, whose name says it',
  'src/components/media/FeedAutoplayVideo.tsx Playing without sound. Tap the video to open it full screen.': 'mostly drawn in the button that opens the video, where it would be a second stop',
  'src/features/media/components/CurrentPictureBadge.tsx `${strength} current picture`': 'the words beside the bars say the same',
  'src/components/passport/PassportTabReorderSheet.tsx `Drag to reorder ${TAB_LABELS[key]}`': 'a drag; the two arrow buttons beside it do the same',
  // Pictures and drawings.
  'app/(auth)/sign-in.tsx Rumazi passport': 'an ornament beside the button "Create your Passport"',
  'src/components/StampShareCard.tsx `${art.categoryLabel} stamp artwork`': 'drawn outside the screen, for the picture that is shared',
  'src/components/admin/PrivatePhotos.tsx name': 'the player has the controls of the phone in it, which one element would hide; the button that opened it had this name',
  'src/components/compass/CompassChatBlocks.tsx place.name': 'the button under the picture says the name of the place',
  "src/components/media/GemsFeed.tsx item.location?.name ?? 'Gem image'": 'the ground of the whole screen; the name of the place is written on it',
  'src/components/media/RouteItPlaceSheet.tsx `Map showing ${place.name}`': 'the name and the city are written above the map',
  'src/components/search/SearchResultCard.tsx placeImage.accessibilityLabel ?? undefined': 'the result beside it says what it is, and the badge on the picture where the picture is from',
  'src/features/memories/MemoryVideoSegments.tsx Original Memory video': 'the buttons under it play, stop and enlarge "the original video"',
  'src/features/memories/MemoryVideoSegments.tsx Original Memory video fullscreen': 'the buttons around it play, stop and close "the fullscreen video"',
};

export const silentViews = (sources: Map<string, string>) => unheard(sources).filter(v => !(v.key in MAY_BE_SILENT)).map(v => v.what);
function unheard(sources: Map<string, string>): Array<{ key: string; what: string }> {
  const app = readApp(sources), found: Array<{ key: string; what: string }> = [];
  for (const [file, text] of sources) {
    if (!file.endsWith('.tsx') || file.endsWith('.web.tsx')) continue;
    const icons = new Set([...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'(?:lucide-react-native|react-native-svg)'/g)].flatMap(m => m[1]!.split(',').map(name => name.trim().split(/\s+as\s+/).pop()!)));
    const source = app.load(file);
    /** From a package: a component of the app with such a name is read where it is written. */
    const picture = (n: Tag) => { const from = app.look(source, tagName(n), n); return icons.has(tagName(n)) || typeof from === 'string' && PICTURE.test(from) || /^Animated\.Image$/.test(tagName(n)); };
    /** A shape of react-native-svg: letters in it are drawn, and no screen reader reads them. */
    const drawing = new Set([...text.matchAll(/import\s*([^;]*?)\s*from\s*'react-native-svg'/g)].flatMap(m => m[1]!.replace(/[{}]/g, ',').split(',').map(name => name.trim().split(/\s+as\s+/).pop()!).filter(Boolean)));
    const drawn = (n: ts.JsxElement) => drawing.has(tagName(n));
    const speaks = (n: ts.Node): boolean => ts.isJsxElement(n) && drawn(n) ? false : ts.isJsxText(n) && !!n.text.trim() || ts.isIdentifier(n) && /^(children|body|content)$/.test(n.text) || isTag(n) && !BOX.test(lastName(n)) && !icons.has(lastName(n)) || !!ts.forEachChild(n, c => speaks(c) || undefined);
    (function visit(n: ts.Node) {
      const label = isTag(n) && (lastName(n) === 'View' || picture(n)) ? attribute(n, 'accessibilityLabel') : undefined;
      if (label && isTag(n) && !yes(n, 'accessible') && !upwards(n).slice(1).some(p => isTag(p) && oneElement(p)) && !(ts.isJsxElement(n) && !picture(n) && n.children.some(speaks)))
        found.push({ key: `${file} ${label.initializer!.getText().replace(/^\{|\}$|^"|"$/g, '')}`, what: `${place(source, n)} has a name that iOS does not speak: make it accessible` });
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
  assert.equal(silentViews(new Map([['app/page.tsx', `import Svg, { Text as SvgText } from 'react-native-svg'; export default () => <View accessibilityLabel="Stamp"><Svg><SvgText>WORLD</SvgText></Svg></View>;`]])).length, 1); // letters that are drawn are not read
  assert.deepEqual([of('<View accessible accessibilityLabel="Loading"><ActivityIndicator /></View>'), of('<View accessibilityLabel="Stops"><Text>Two</Text></View>'), of('<View accessibilityLabel="Stops">{stops.map(stop => <Stop key={stop} />)}</View>'), of('<Pressable><View accessibilityLabel="Seen"><Sight /></View></Pressable>'), of('<View><Sight /></View>')], [0, 0, 0, 0, 0]);
});

test('a named picture, drawing, icon or video of a package is found, and one that is spoken, unnamed, in a control or of the app itself is not', () => {
  const of = (jsx: string) => silentViews(new Map([['app/page.tsx', `import { Image as Photo } from 'expo-image'; import Svg, { Path } from 'react-native-svg'; import { Video } from 'expo-av'; import { Eye } from 'lucide-react-native'; import { CachedImage } from './own.tsx'; export default () => ${jsx};`], ['app/own.tsx', 'export const CachedImage = () => null;']])).length;
  assert.deepEqual([of('<Photo accessibilityLabel="A cat" />'), of('<Svg accessibilityLabel="Verified"><Path /></Svg>'), of('<Video accessibilityLabel="A film" />'), of('<Eye accessibilityLabel="Seen" />'), of('<View><Text>Ana</Text><Eye accessibilityLabel="Seen" /></View>')], [1, 1, 1, 1, 1]);
  assert.deepEqual([of('<Photo accessible accessibilityLabel="A cat" />'), of("<Svg accessible={Platform.OS === 'ios'} accessibilityLabel=\"Verified\" />"), of('<Photo />'), of('<Pressable><Photo accessibilityLabel="A cat" /></Pressable>'), of('<CachedImage accessibilityLabel="A cat" />')], [0, 0, 0, 0, 0]);
});

test('every named view of the app that holds nothing to read, and every named picture, is spoken on iOS', () => {
  assert.deepEqual(silentViews(appSources()), []);
});

test('each name that may stay silent is still there', () => {
  const keys = new Set(unheard(appSources()).map(v => v.key));
  assert.deepEqual(Object.keys(MAY_BE_SILENT).filter(key => !keys.has(key)), []);
});

test('every named spinner of the app is spoken on iOS', () => {
  assert.deepEqual(silentSpinners(appSources()), []);
});
