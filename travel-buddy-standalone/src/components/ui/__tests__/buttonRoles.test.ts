/**
 * VoiceOver and TalkBack say "button" only when a pressable has a role. Without one the words are read like any other
 * text, and nothing tells a person that they can be pressed. (namedButtons.test.ts looks after the words themselves.)
 *
 * The whole app is looked at, apart from the files below. Not looked at: a pressable that takes its attributes from
 * elsewhere, one that is hidden from a screen reader, and one that only answers to a long press.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, lastName, place, readApp, standsFor, tagName, type Tag } from './appTree.ts';

/** Still to do, with the number of buttons left. The number only goes down; a file without any left goes off the list. */
const TO_DO: Record<string, number> = {};
/** No page draws these. A test below fails as soon as one does: then the file goes off the list and its buttons get a role. */
const NOT_DRAWN = [
  'src/components/AttachController.tsx',
  'src/components/AvailabilityCard.tsx',
  'src/components/CloseFriendsSheet.tsx',
  'src/components/LocationStatusPill.tsx',
  'src/components/MemoriesStrip.tsx',
  'src/components/PassportSections.tsx',
  'src/components/PassportStampsRail.tsx',
  'src/components/PostOwnerMenu.tsx',
  'src/components/PostcardTile.tsx',
  'src/components/RealPostsList.tsx',
  'src/components/ReportPostSheet.tsx',
  'src/components/SavedPlacesMapView.tsx',
  'src/components/StoriesStrip.tsx',
  'src/components/TelegraphActivityInviteCard.tsx',
  'src/components/TravelerRow.tsx',
  'src/components/domainCards.tsx',
  'src/components/interaction/MessageRequestCard.tsx',
  'src/components/interaction/ProfileActionBar.tsx',
  'src/components/interaction/SocialSafetyControlsScreen.tsx',
  'src/components/map/MapEntityPreviewCard.tsx',
  'src/components/selectors/LocationPrivacySelector.tsx',
];

const PRESSED = /^(ImagePressable|Pressable|DraftDismiss|TouchableOpacity|TouchableHighlight|TouchableWithoutFeedback|TouchableNativeFeedback|RectButton|BorderlessButton)$/;

function eachTag(sources: Map<string, string>, see: (file: string, n: Tag, app: ReturnType<typeof readApp>) => boolean): string[] {
  const app = readApp(sources), found: string[] = [];
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && see(file, n, app)) found.push(place(source, n));
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}
const handedOn = (n: Tag) => (ts.isJsxElement(n) ? n.openingElement : n).attributes.properties.some(ts.isJsxSpreadAttribute);
const hidden = (n: Tag) => /false/.test(attribute(n, 'accessible')?.initializer?.getText() ?? '');

export const buttonsWithoutRole = (sources: Map<string, string>) => eachTag(sources, (file, n, app) => {
  if (!attribute(n, 'onPress') || attribute(n, 'accessibilityRole') || attribute(n, 'role') || handedOn(n) || hidden(n)) return false;
  if (PRESSED.test(lastName(n))) return true;
  return standsFor(app.look(app.load(file), tagName(n), n)).some(name => PRESSED.test(name));
});

/** A switch says that it is one and whether it is on, but not what it is for: the words beside it are another element. */
export const switchesWithoutName = (sources: Map<string, string>) => eachTag(sources, (_file, n) =>
  /^(Saving)?Switch$/.test(lastName(n)) && !attribute(n, 'accessibilityLabel') && !attribute(n, 'aria-label') && !handedOn(n) && !hidden(n));

/** `busy` on React Native's own switch is not said on iOS: SavingSwitch says it in the hint. */
export const switchesSilentlyBusy = (sources: Map<string, string>) => eachTag(sources, (file, n) =>
  lastName(n) === 'Switch' && file !== 'src/components/ui/SavingSwitch.tsx' && (/\bbusy\b/.test(attribute(n, 'accessibilityState')?.getText() ?? '') || !!attribute(n, 'aria-busy')));

/** The files that a page of the app leads to, by their imports. */
export function drawnFiles(sources: Map<string, string>): Set<string> {
  const app = readApp(sources), seen = new Set<string>(), next = [...sources.keys()].filter(file => file.startsWith('app/'));
  while (next.length) {
    const file = next.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, spec] of sources.get(file)!.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*|import\s+)['"]([^'"]+)['"]/g)) {
      const target = app.resolve(file, spec!.replace(/\.js$/, ''));
      if (target) next.push(target);
    }
  }
  return seen;
}

const page = (jsx: string) => new Map([['app/page.tsx', `const Moving = Animated.createAnimatedComponent(Pressable); const Leave = last ? DraftDismiss : Pressable; export default () => ${jsx};`]]);

test('a pressable without a role is found, and one that is not for a screen reader is not', () => {
  const of = (attributes: string, tag = 'Pressable') => buttonsWithoutRole(page(`<${tag} ${attributes}><Text>Go</Text></${tag}>`)).length;
  assert.deepEqual([of('onPress={go}'), of('onPress={go} accessibilityLabel="Go"'), of('onPress={go}', 'Moving'), of('onPress={go}', 'ImagePressable')], [1, 1, 1, 1]);
  assert.deepEqual([of('onPress={go}', 'DraftDismiss'), of('onPress={go}', 'Leave'), of('onPress={go} accessibilityRole="button"', 'DraftDismiss')], [1, 1, 0]); // a close button that asks before it drops what was typed
  assert.deepEqual([of('onPress={go} accessibilityRole="button"'), of('onPress={go} role="link"'), of('onPress={go} accessible={false}'), of('onPress={go} {...rest}'), of('onLongPress={drag}')], [0, 0, 0, 0, 0]);
});

test('a switch without a name is found', () => {
  assert.deepEqual([switchesWithoutName(page('<Switch value={on} />')).length, switchesWithoutName(page('<Switch accessibilityLabel="Open" value={on} />')).length], [1, 0]);
});

test('every button of the app says that it is one', () => {
  const left = new Map<string, string[]>();
  for (const at of buttonsWithoutRole(appSources())) { const file = at.replace(/:\d+$/, ''); left.set(file, [...left.get(file) ?? [], at]); }
  const more = [...left].filter(([file, all]) => !NOT_DRAWN.includes(file) && all.length > (TO_DO[file] ?? 0)).flatMap(([, all]) => all);
  assert.deepEqual(more, [], 'Give it accessibilityRole="button", or "link" when it leaves the app.');
});

test('every switch of the app says what it is for', () => {
  assert.deepEqual(switchesWithoutName(appSources()), [], 'Give it an accessibilityLabel, in the words that stand beside it.');
});

test('a switch that says it is busy says so on iOS too', () => {
  const of = (jsx: string) => switchesSilentlyBusy(page(jsx)).length;
  assert.deepEqual([of('<Switch accessibilityState={{ busy }} />'), of('<Switch aria-busy={saving} />'), of('<Switch accessibilityState={{ checked }} />'), of('<SavingSwitch busy={saving} />')], [1, 1, 0, 0]);
  assert.deepEqual(switchesSilentlyBusy(appSources()), [], 'Use SavingSwitch.');
});

test('no page draws the files that are left out', () => {
  const sources = appSources(), drawn = drawnFiles(sources);
  for (const file of [...NOT_DRAWN, ...Object.keys(TO_DO)]) assert.ok(sources.has(file), `${file} was not found: take it off the list`);
  assert.deepEqual(NOT_DRAWN.filter(file => drawn.has(file)), [], 'A page draws it now: take it off the list and give its buttons a role.');
  assert.deepEqual(Object.keys(TO_DO).filter(file => !drawn.has(file)), [], 'The imports were not followed.');
});
