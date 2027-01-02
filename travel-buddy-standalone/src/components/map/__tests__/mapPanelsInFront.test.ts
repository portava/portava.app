/**
 * The map draws its card of nearby places and its zoom buttons on layers of their own (zIndex). A panel without one
 * lies behind them, although the page draws it later: "Protect your home area" could not be seen at all, and of
 * "Meet here" the card covered the text field and the button. No test of a panel alone can notice that.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { appSources, attribute, functionAround, isTag, lastName, place, readApp, upwards, type Source, type Tag } from '../../ui/__tests__/appTree.ts';
import { sheetsOf, styleOf } from '../../ui/__tests__/appStyles.ts';
import { CARD_CARDS_HEIGHT, CARD_STRIP_HEIGHT, MAP_STATUS_ROOM, ZOOM_BUTTONS_HEIGHT } from '../mapBottomLayout.ts';

const PAGE = 'app/map/index.tsx';
const { load, kindOf } = readApp(appSources());

function tagsOf(source: Source, node: ts.Node): Tag[] {
  const found: Tag[] = [];
  (function visit(n: ts.Node) { if (isTag(n)) found.push(n); ts.forEachChild(n, visit); })(node);
  return found;
}
const layer = (source: Source, n: Tag) => Number(styleOf(n, sheetsOf(source.tree)).zIndex ?? 0);
/** The outermost tag of everything the component itself returns. */
const outermost = (source: Source, node: ts.Node) => tagsOf(source, node).filter(n => {
  const around = upwards(n), outer = around.findIndex((p, k) => k > 0 && (isTag(p) || ts.isReturnStatement(p)));
  return outer > 0 && ts.isReturnStatement(around[outer]!) && functionAround(around[outer]!) === node;
});

test('a panel that the map opens lies in front of its card and its zoom buttons', () => {
  const page = load(PAGE), tags = tagsOf(page, page.tree);
  const card = tags.find(n => lastName(n) === 'MapCarousel')!, buttons = tags.find(n => lastName(n) === 'MapFloatingControls')!;
  const drawnBy = (n: Tag) => {
    const { made } = kindOf(page, n);
    const boxes = made ? outermost(made.source, made.node) : [];
    assert.ok(made && boxes.length, `${place(page, n)} <${lastName(n)}>: nothing found that it draws`);
    return boxes.map(t => ({ at: place(made.source, t), layer: layer(made.source, t) }));
  };
  const behind = Math.max(layer(page, card), ...drawnBy(buttons).map(t => t.layer));
  assert.equal(behind, 20);

  const panels = tags.filter(n => /^(MeetHereSheet|OptimizeTodaySheet|LocateFriendsPanel|LivePlaceSheet|MapSearchSheet|ProtectAreaPanel)$/.test(lastName(n))); // the last one is "Protect your … area"
  assert.equal(panels.length, 6);
  const own = tags.filter(n => /\bs2\.ttlChooser\b/.test(attribute(n, 'style')?.getText() ?? '')); // how long to locate friends
  assert.equal(own.length, 1);
  const low = [...panels.flatMap(drawnBy), ...own.map(n => ({ at: place(page, n), layer: layer(page, n) }))].filter(t => t.layer <= behind);
  assert.deepEqual(low, [], 'Give the outermost box of the panel a zIndex above the zoom buttons.');
});

test('what stands at the bottom takes its place from the shared layout, not at a distance of its own', () => {
  const page = load(PAGE), tags = tagsOf(page, page.tree);
  const tag = (name: string) => tags.find(n => lastName(n) === name)!;
  assert.match(attribute(tag('MapCarousel'), 'style')!.getText(), /bottom: bottom\.card, maxHeight: bottom\.cardMax/);
  assert.equal(attribute(tag('MapFloatingControls'), 'bottomInset')?.getText(), 'bottomInset={bottom.zoom}');
  const shelf = tags.find(n => /\bs\.shelf\b/.test(attribute(n, 'style')?.getText() ?? ''))!;
  assert.match(attribute(shelf, 'style')!.getText(), /bottom: bottom\.shelf/);
  assert.match(attribute(shelf, 'onLayout')!.getText(), /setShelfHeight\(e\.nativeEvent\.layout\.height\)/);
  const bar = upwards(tag('AskCompassBar')).find((n): n is Tag => isTag(n) && /\bs\.bottomOverlay\b/.test(attribute(n, 'style')?.getText() ?? ''))!;
  assert.match(attribute(bar, 'onLayout')!.getText(), /if \(!asking\) setBarHeight\(e\.nativeEvent\.layout\.height\)/); // with the keyboard open it is as tall as that

  // Nothing else hangs at a fixed distance there; only a panel that lies in front of everything may.
  const fixed = tags.filter(n => /insets\.bottom \+ \d/.test(attribute(n, 'style')?.getText() ?? '') || /insets\.bottom \+ \d/.test(attribute(n, 'bottomInset')?.getText() ?? ''));
  assert.deepEqual(fixed.filter(n => !/\bs2\.ttlChooser\b/.test(attribute(n, 'style')?.getText() ?? '')).map(n => place(page, n)), []);
  for (const name of ['LivePulseCard', 'TimeMachineControl', 'MapBottomActions']) {
    assert.ok(upwards(tag(name)).includes(shelf), `<${name}> does not stand on the shelf`);
  }
  for (const chip of ['moreChip', 'altChip']) {
    const found = tags.find(n => attribute(n, 'style')?.getText() === `style={s2.${chip}}`)!;
    assert.ok(upwards(found).includes(shelf), `${chip} does not stand on the shelf`);
    assert.equal(styleOf(found, sheetsOf(page.tree)).position, undefined);
  }
});

test('the layout knows the real heights of the card and of the zoom buttons', () => {
  const card = readFileSync('src/components/map/MapCarousel.tsx', 'utf8');
  const height = (name: string) => Number(new RegExp(`^const ${name} = (\\d+);`, 'm').exec(card)?.[1]);
  assert.equal(height('PEEK_HEIGHT'), CARD_STRIP_HEIGHT);
  assert.equal(height('CARD_AREA_HEIGHT'), CARD_CARDS_HEIGHT);
  assert.match(card, /^const DETENT_MEDIUM_H += PEEK_HEIGHT \+ CARD_AREA_HEIGHT;/m);
  assert.match(card, /^const DETENT_FULL_H += Math\.round\(SCREEN_HEIGHT \* 0\.72\);/m);
  const buttons = load('src/components/map/MapFloatingControls.tsx');
  const parts = tagsOf(buttons, buttons.tree).filter(n => lastName(n) === 'Pressable').map(n => attribute(n, 'style')!.getText());
  assert.equal(parts.length, 3); // three round ones, with a gap of 8 between them
  assert.ok(ZOOM_BUTTONS_HEIGHT >= 3 * 44 + 2 * 8, `${ZOOM_BUTTONS_HEIGHT}`);
});

test('while somebody asks Compass the zoom buttons are gone, and the bar keeps its place in the page', () => {
  const page = load(PAGE), tags = tagsOf(page, page.tree);
  const tag = (name: string) => tags.find(n => lastName(n) === name)!;
  assert.equal(attribute(tag('AskCompassBar'), 'onAsking')?.getText(), 'onAsking={setAsking}');
  const choice = upwards(tag('MapFloatingControls')).find(ts.isConditionalExpression);
  assert.match(choice!.condition.getText(), /^asking \|\| /); // above the keyboard they would lie on "Send"
  assert.equal(choice?.whenTrue.getText(), 'null');
  // A box that gets or loses a layer is put into the page anew by React Native, with the text field in it: the field
  // loses the keyboard at once (seen on an iPhone). So nothing around the bar may look at `asking`.
  // The card would lie on the lifted bar on a small phone: it is only made invisible, so its place in the row of cards stays.
  assert.match(attribute(tag('MapCarousel'), 'style')!.getText(), /asking && s\.away/);
  const around = upwards(tag('AskCompassBar')).filter(isTag).filter(n => /\basking\b/.test(attribute(n, 'style')?.getText() ?? ''));
  assert.deepEqual(around.map(n => place(page, n)), []);
});

test('the bar leaves room for the line that says how many places the map shows', () => {
  const page = load(PAGE);
  const bar = upwards(tagsOf(page, page.tree).find(n => lastName(n) === 'AskCompassBar')!).find((n): n is Tag => isTag(n) && /\bs\.bottomOverlay\b/.test(attribute(n, 'style')?.getText() ?? ''))!;
  assert.match(attribute(bar, 'style')!.getText(), /paddingBottom: Math\.max\(space\.sm, MAP_STATUS_ROOM - Math\.max\(insets\.bottom, space\.md\)\)/);
  const map = load('src/components/discovery/DiscoveryMapView.tsx');
  const line = tagsOf(map, map.tree).find(n => attribute(n, 'testID')?.getText() === 'testID="discovery-map-status"')!;
  assert.match(attribute(line, 'style')!.getText(), /bottom: bottomInset \+ 20/);
  assert.equal(MAP_STATUS_ROOM >= 20 + 26, true);
  // "Center map on my location" stands beside that line. A card on its upper edge took a part of the button.
  const button = tagsOf(map, map.tree).find(n => attribute(n, 'testID')?.getText() === 'testID="discovery-map-recenter"')!;
  assert.match(attribute(button, 'style')!.getText(), /s\.recenterBtn, \{ bottom: bottomInset \+ 14 \}/);
  assert.match(map.tree.text, /recenterBtn: \{[^}]*height: avatar\.s44/);
  assert.equal(MAP_STATUS_ROOM >= 14 + 44, true, 'the card and the bar begin above the button');
});
