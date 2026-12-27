/**
 * VoiceOver and TalkBack say "button" only when a pressable has a role. Without one the words are read like any other
 * text, and nothing tells a person that they can be pressed. (namedButtons.test.ts looks after the words themselves.)
 *
 * The whole app is not there yet: FOLDERS lists what is, and grows. Not looked at: a pressable that takes its
 * attributes from elsewhere, one that is hidden from a screen reader, and one that only answers to a long press.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp } from './appTree.ts';

const FOLDERS = [
  'app/compass-',
  'app/profile/edit/',
  'app/reminders/',
  'app/settings/',
  'app/trip/',
  'src/components/compass/',
  'src/components/CompassTelegraphTray.tsx',
  'src/components/map/AskCompassBar.tsx',
  'src/components/trip/',
  'src/features/trips/',
];

const PRESSED = /^(Pressable|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|TouchableNativeFeedback|RectButton|BorderlessButton)$/;

export function buttonsWithoutRole(sources: Map<string, string>, folders: string[]): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx') || !folders.some(folder => file.startsWith(folder))) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && PRESSED.test(lastName(n)) && attribute(n, 'onPress') && !attribute(n, 'accessibilityRole') && !attribute(n, 'role')) {
        const handedOn = (ts.isJsxElement(n) ? n.openingElement : n).attributes.properties.some(ts.isJsxSpreadAttribute);
        const hidden = /false/.test(attribute(n, 'accessible')?.initializer?.getText() ?? '');
        if (!handedOn && !hidden) found.push(place(source, n));
      }
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

test('a pressable without a role is found, and one that is not for a screen reader is not', () => {
  const of = (attributes: string) => buttonsWithoutRole(new Map([['app/page.tsx', `export default () => <Pressable ${attributes}><Text>Go</Text></Pressable>;`]]), ['app/']).length;
  assert.deepEqual([of('onPress={go}'), of('onPress={go} accessibilityLabel="Go"')], [1, 1]);
  assert.deepEqual([of('onPress={go} accessibilityRole="button"'), of('onPress={go} role="link"'), of('onPress={go} accessible={false}'), of('onPress={go} {...rest}'), of('onLongPress={drag}')], [0, 0, 0, 0, 0]);
});

test('every button in these folders says that it is one', () => {
  const sources = appSources();
  for (const folder of FOLDERS) assert.ok([...sources.keys()].some(file => file.startsWith(folder)), `${folder} was not found`);
  assert.deepEqual(buttonsWithoutRole(sources, FOLDERS), [], 'Give it accessibilityRole="button", or "link" when it leaves the app.');
});
