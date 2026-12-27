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
const PRESSED = /^(ImagePressable|Pressable|TouchableOpacity|TouchableHighlight)$/;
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
  'app/(tabs)/events.tsx Clear city filter': '30x30: between the text field and the Search button, 8 from each',
  'app/(tabs)/events.tsx Clear active city filter': '28x28: 42 points between the header and the invitations banner',
  'app/events/create/index.tsx `Dismiss ${s.category} suggestion`': '22x22: in a chip of a row that wraps, 4 from the button beside it',
  'app/events/create/index.tsx Clear end date and time': '31x31: 39 points between the time field and the edge of the screen',
  'app/meetup/[id].tsx `Vote ${v} for ${showMeetupDay(opt.proposedDate)}, ${timeOptionPill(opt)}`': '34x34: 34 wide and 8 from the next vote',
  'app/memory/[id].tsx Search your memories': '36x36: touches the owner menu, and is 16 from the report button',
  'app/memory/[id].tsx Memory options': '38x38: touches the search button',
  'app/memory/[id].tsx Report this memory': '36x36: 16 from the search button',
  'src/components/CommentsSheet.tsx Edit your reply': '32x28: in a column of small buttons, 6 apart',
  'src/components/CommentsSheet.tsx `Delete ${whose}`': '32x28 33x29: in a column of small buttons, 6 apart',
  'src/components/CommentsSheet.tsx Cancel reply': '30x30 30x30: a line of 24 points between the comments and the text field',
  'src/components/CommentsSheet.tsx Close comments': '40x40: right under the grip of the sheet, which is a button too',
  "src/components/DailyBriefCard.tsx Refresh today's brief": '37x37: between the title and the arrow, 8 from it, which are buttons too',
  'src/components/DatePickerField.tsx `Clear ${label}`': '30x30: 8 from the date, and 12 from the edge of a field that often has another beside it',
  'src/components/DiscoveryWall.tsx `Share ${gem.name}`': '42x42: in a row of buttons, 4 apart',
  "src/components/DiscoveryWall.tsx reported ? 'Gem reported' : 'Report gem'": '42x42: in a row of buttons, 4 apart',
  "src/components/DiscoveryWall.tsx reported ? 'Pick reported' : 'Report pick'": '42x42: in a row of buttons, 8 apart',
  'src/components/HighlightComposer.tsx Clear location': '44x29: high enough: the row stretches it to its own height, which is not read here',
  'src/components/LivePulseCard.tsx `Dismiss ${item.title}`': '32x32: 8 from the hide menu beside it and 8 from the edge of the card',
  "src/components/MeetupCreationSheet.tsx `Remove ${u.name || u.handle || 'guest'} from invitees`": '28x28: in a chip of a row that wraps',
  'src/components/PassportHero.tsx Edit profile photo or highlight': '27x27: lies on the ring around the photo, which is a button too',
  'src/components/PeopleYouMayKnow.tsx `Dismiss ${displayName}`': '36x36: lies on the corner of the person, who is a button too',
  'src/components/PostcardComposer.tsx `Move stamp, ${c.label}`': '34x34: 26 wide and 8 from the next corner',
  "src/components/cards/EventCard.tsx isSaved ? 'Unsave event' : 'Save event'": '36x36: between the hide menu and the RSVP button',
  'src/components/discovery/SubmitPlaceSheet.tsx STAR_NAMES[star - 1]': '40x40: 28 wide and 8 from the next star',
  'src/components/media/AddGemForm.tsx Clear linked place': '50x30: high enough: the row stretches it to its own height, which is not read here',
  'src/components/passport/PassportTabReorderSheet.tsx `Move ${TAB_LABELS[key]} right`': '38x52: between the left arrow and the grip, 6 from each',
  'src/components/trip/DestinationListEditor.tsx `Move destination ${visIdx + 1} up`': '30x30: 2 above the other arrow',
  'src/components/trip/DestinationListEditor.tsx `Move destination ${visIdx + 1} down`': '30x30: 2 below the other arrow',
  'src/components/trip/DestinationListEditor.tsx `Clear dates for stop ${visIdx + 1}`': '24x24: beside the dates, and 8 from the bin',
  'src/components/trip/DestinationListEditor.tsx `Remove stop ${visIdx + 1}`': '31x33: 35 points between the fields and the edge that the list cuts off',
  'src/components/ui/MediaAttachmentTray.tsx Cancel upload': '36x36: three buttons on a picture of 80 points that cuts off what stands out',
  'src/components/ui/MediaAttachmentTray.tsx Remove attachment': '36x36: three buttons on a picture of 80 points that cuts off what stands out',
  "src/components/ui/MediaAttachmentTray.tsx item.isCover ? 'Cover photo' : 'Set as cover'": '36x36: three buttons on a picture of 80 points that cuts off what stands out',
  'src/features/media/components/MediaMapCanvas.tsx gemPinName(g)': '26x26: a pin on the map, with other pins around it',
};

/** Small targets that nobody has judged yet, per screen or folder. A new one makes the number wrong; so does a repair, which lowers it. */
const NOT_JUDGED: Record<string, number> = {
  'app/(rent-a-buddy)': 70, 'app/admin': 12, 'src/components/rentabuddy': 1,
  'app/(tabs)/ai.tsx': 1, 'app/availability.tsx': 2, 'app/circle-presence.tsx': 1, 'app/circle.tsx': 1, 'app/events/create/index.tsx': 1, 'app/map/index.tsx': 1, 'app/memory/[id].tsx': 1, 'app/messages/[id].tsx': 2,
  'app/profile/verification.tsx': 1, 'app/route/[id].tsx': 1, 'app/saved-people.tsx': 1,
  'src/components/CloseFriendsSheet.tsx': 2, 'src/components/DiscoveryWall.tsx': 1, 'src/components/EditHistorySheet.tsx': 1, 'src/components/GroupChatScreen.tsx': 1,'src/components/PostOwnerMenu.tsx': 1, 'src/components/PulseFeedCard.tsx': 1,
  'src/components/PulseLiveCarousel.tsx': 1, 'src/components/ReportPostSheet.tsx': 1, 'src/components/RouteMinimapView.tsx': 1, 'src/components/SavedPlacesMapView.tsx': 1, 'src/components/StoryViewer.tsx': 1,
  'src/components/TripInviteLinksSheet.tsx': 1, 'src/components/TripPage.tsx': 2, 'src/components/TrustScoreCard.tsx': 1, 'src/components/circle/MeetingPointCard.tsx': 4, 'src/components/circle/MyCircleMembersPanel.tsx': 1,
  'src/components/domainCards.tsx': 1, 'src/components/events/EventCommunitySection.tsx': 1, 'src/components/interaction/ProfileActionBar.tsx': 1, 'src/components/layover/LayoverPlanSection.tsx': 4,
  'src/components/layover/LayoverRecsSection.tsx': 1, 'src/components/map/AskCompassBar.tsx': 1, 'src/components/map/MapContributionSheet.tsx': 1, 'src/components/map/MapEntityPreviewCard.tsx': 1,
  'src/components/map/MapSearchSheet.tsx': 1, 'src/components/map/MeetHereSheet.tsx': 2, 'src/components/map/WhyShownSheet.tsx': 1,
};
const fileOf = (s: Small) => s.key.slice(0, s.key.indexOf('.tsx') + 4);
const FOLDERS = Object.keys(NOT_JUDGED).filter(name => !name.endsWith('.tsx'));
const areaOf = (s: Small) => FOLDERS.find(folder => fileOf(s).startsWith(`${folder}/`)) ?? fileOf(s);

const sizes = (body: string, before = '', styles = '') => smallTargets(new Map([['app/page.tsx',
  `import { X, Plus } from 'lucide-react-native';\n${before}\nexport function Page() { ${styles.includes('useTelegraphTheme') ? styles : ''} return ${body}; }\nconst s = StyleSheet.create({ box: { width: 30, height: 30 }, pad: { padding: 4 }, tall: { minHeight: 44, paddingHorizontal: space.md } });\nconst makeStyles = (p) => StyleSheet.create({ dismiss: { padding: 2 } });`]])).map(t => [t.w, t.h]);

test('an icon button that is smaller than 44 points with its hitSlop is found', () => {
  const close = (attributes: string) => sizes(`<Pressable onPress={go} ${attributes}><X size={20} /></Pressable>`);
  assert.deepEqual([close(''), close('hitSlop={8}'), close('hitSlop={11}'), close('hitSlop={layout.hitSlop}')], [[[20, 20]], [[36, 36]], [[42, 42]], [[32, 32]]]);
  assert.deepEqual(close('style={s.pad} hitSlop={{ top: 8, bottom: 8, left: 4, right: 20 }}'), [[52, 44]].filter(([w, h]) => w! < 44 || h! < 44));
  assert.deepEqual(close('style={s.pad} hitSlop={{ top: 8, bottom: 8, left: 4 }}'), [[32, 44]]);
  assert.deepEqual([close('style={s.box}'), close('style={[s.box, busy && s.off]}'), close('style={({ pressed }) => [s.box, pressed && s.off]}')], [[[30, 30]], [[30, 30]], [[30, 30]]]);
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
  const open = smallTargets(appSources()).filter(s => !(s.key in NO_ROOM)), count: Record<string, number> = {};
  for (const s of open) count[areaOf(s)] = (count[areaOf(s)] ?? 0) + 1;
  const wrong = [...new Set([...Object.keys(count), ...Object.keys(NOT_JUDGED)])].filter(area => (count[area] ?? 0) !== (NOT_JUDGED[area] ?? 0));
  assert.deepEqual(wrong.map(area => ({ area, expected: NOT_JUDGED[area] ?? 0, found: open.filter(s => areaOf(s) === area).map(s => `${s.what} (${s.key.slice(fileOf(s).length + 1)})`) })), [],
    'Make up the rest with hitSlop, as far as the next control lets you. If it does not, say what is in the way in NO_ROOM.');
});

test('each reason is still needed, and for the same buttons', () => {
  const found: Record<string, string[]> = {};
  for (const s of smallTargets(appSources())) (found[s.key] ??= []).push(`${s.w}x${s.h}`);
  assert.deepEqual(Object.keys(NO_ROOM).map(key => [key, (found[key] ?? []).join(' ')]), Object.entries(NO_ROOM).map(([key, reason]) => [key, reason.slice(0, reason.indexOf(':'))]));
});
