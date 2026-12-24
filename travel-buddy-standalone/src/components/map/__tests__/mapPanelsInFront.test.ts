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

  const panels = tags.filter(n => /^(MeetHereSheet|OptimizeTodaySheet|LocateFriendsPanel|LivePlaceSheet|MapSearchSheet)$/.test(lastName(n)));
  assert.equal(panels.length, 5);
  const own = tags.filter(n => /\bs2\.ttlChooser\b/.test(attribute(n, 'style')?.getText() ?? '')); // "Protect your … area", and how long to locate friends
  assert.equal(own.length, 2);
  const low = [...panels.flatMap(drawnBy), ...own.map(n => ({ at: place(page, n), layer: layer(page, n) }))].filter(t => t.layer <= behind);
  assert.deepEqual(low, [], 'Give the outermost box of the panel a zIndex above the zoom buttons.');
});

test('the zoom buttons stand above the card of nearby places, not on the button that opens it', () => {
  const page = load(PAGE), tags = tagsOf(page, page.tree);
  const above = (name: string, text: string | undefined) => {
    const found = /insets\.bottom \+ (\d+)/.exec(text ?? '');
    assert.ok(found, `<${name}>: how far above the edge?`);
    return Number(found[1]);
  };
  const tag = (name: string) => tags.find(n => lastName(n) === name)!;
  const card = readFileSync('src/components/map/MapCarousel.tsx', 'utf8');
  const height = (name: string) => {
    const found = new RegExp(`^const ${name} = (\\d+);`, 'm').exec(card);
    assert.ok(found, `${name}: not found in MapCarousel.tsx`);
    return Number(found[1]);
  };
  assert.match(card, /^const DETENT_MEDIUM_H +=/m); // the height it opens with: the strip and the cards
  const top = above('MapCarousel', attribute(tag('MapCarousel'), 'style')?.getText()) + height('PEEK_HEIGHT') + height('CARD_AREA_HEIGHT');
  const buttons = above('MapFloatingControls', attribute(tag('MapFloatingControls'), 'bottomInset')?.getText());
  assert.ok(buttons >= top, `the buttons start at ${buttons}, the card ends at ${top}`);
});

test('while somebody asks Compass the zoom buttons are gone, and the bar keeps its place in the page', () => {
  const page = load(PAGE), tags = tagsOf(page, page.tree);
  const tag = (name: string) => tags.find(n => lastName(n) === name)!;
  assert.equal(attribute(tag('AskCompassBar'), 'onAsking')?.getText(), 'onAsking={setAsking}');
  const choice = upwards(tag('MapFloatingControls')).find(ts.isConditionalExpression);
  assert.equal(choice?.condition.getText(), 'asking'); // above the keyboard they would lie on "Send"
  assert.equal(choice?.whenTrue.getText(), 'null');
  // A box that gets or loses a layer is put into the page anew by React Native, with the text field in it: the field
  // loses the keyboard at once (seen on an iPhone). So nothing around the bar may look at `asking`.
  const around = upwards(tag('AskCompassBar')).filter(isTag).filter(n => /\basking\b/.test(attribute(n, 'style')?.getText() ?? ''));
  assert.deepEqual(around.map(n => place(page, n)), []);
});
