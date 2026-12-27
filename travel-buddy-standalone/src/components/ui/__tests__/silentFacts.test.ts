/**
 * A control with a label of its own hides the texts drawn inside it: VoiceOver and TalkBack read the label, the value,
 * the hint and the state, and nothing else. So a price, a count, a city or "Leaving…" that is only drawn is there for
 * those who see it and for nobody else. This reads the sources and finds each value a labelled control draws that none
 * of the four mentions, and each spinner drawn in a control that does not say that it is busy.
 *
 * A value counts as mentioned when all the names it is made of are also in the label, the value, the hint or the state,
 * directly or through a `const` of the component. What it is shown under (`busy` in `busy ? word : null`) is no part of it.
 * Not seen: a fixed sentence, a colour, an icon, and what a component of its own draws from its props.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, functionAround, isTag, lastName, place, readApp, tagName, upwards, type Source, type Tag } from './appTree.ts';

/** These hold several elements, and a label on them does not silence what is in them unless they are `accessible`. Every other one that is given a label is a control, a component of our own around a Pressable too. */
const HOLDER = /^(View|ScrollView|KeyboardAvoidingView|SafeAreaView|FlatList|SectionList|Text|Svg|div|section|nav|ul|\w*(Modal|Sheet|Dialog))$/;
const LABEL = ['accessibilityLabel', 'aria-label'];
const SPOKEN = [...LABEL, 'accessibilityValue', 'aria-valuetext', 'accessibilityHint', 'accessibilityState', 'aria-busy', 'aria-selected', 'aria-checked', 'aria-expanded'];
/** Names that say nothing of what is drawn. */
const PLAIN = /^(length|toLowerCase|toUpperCase|trim|join|filter|map|slice|toString|toFixed|toLocale\w*|String|Number|Math|round|Boolean|Date|undefined|null|key|id|index|i|idx|t|s|styles)$/;

export function silentFacts(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [];

  /** The names a value is made of: the last part of `item.city`, `city`, and those of a `const` of the same component. */
  function names(source: Source, n: ts.Node, into = new Set<string>(), seen = new Set<ts.Node>()): Set<string> {
    if (seen.has(n)) return into;
    seen.add(n);
    if (ts.isPropertyAccessExpression(n) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) {
      if (!PLAIN.test(n.name.text)) into.add(n.name.text); else names(source, n.expression, into, seen);
      return into;
    }
    if (ts.isPropertyAssignment(n)) return names(source, n.initializer, into, seen);
    if (ts.isShorthandPropertyAssignment(n)) return names(source, n.name, into, seen);
    if (ts.isIdentifier(n)) {
      if (!PLAIN.test(n.text)) into.add(n.text);
      const made = app.look(source, n.text, n);
      if (made && typeof made !== 'string' && made.source === source && functionAround(made.node) && !ts.isFunctionLike(made.node)) names(source, made.node, into, seen);
      return into;
    }
    if (ts.isJsxAttribute(n) || ts.isTypeNode(n)) return into;
    ts.forEachChild(n, c => { names(source, c, into, seen); });
    return into;
  }

  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && ts.isJsxElement(n) && LABEL.some(l => attribute(n, l)) && (!HOLDER.test(lastName(n)) || attribute(n, 'accessible')) && !/^\{false\}$/.test(attribute(n, 'accessible')?.initializer?.getText() ?? '')) look(n);
      ts.forEachChild(n, visit);
    })(source.tree);

    function look(control: ts.JsxElement) {
      const said = new Set<string>(); let busy = false;
      for (const name of SPOKEN) {
        const a = attribute(control, name); if (!a) continue;
        names(source, a.initializer ?? a, said);
        if (name === 'aria-busy' || name === 'accessibilityState' && /\bbusy\b|^\{\w+\}$/.test(a.initializer?.getText() ?? '')) busy = true;
      }
      const seen = new Set<ts.Node>();
      (function drawn(n: ts.Node, text: boolean) {
        if (seen.has(n) || ts.isJsxAttribute(n) || ts.isJsxSpreadAttribute(n)) return;
        seen.add(n);
        if (isTag(n) && n !== control) {
          if (attribute(n, 'accessibilityElementsHidden') || attribute(n, 'aria-hidden')) return;
          if (lastName(n) === 'ActivityIndicator' && !busy) found.push(`${place(source, control)} draws a spinner and does not say that it is busy`);
        }
        const inText = text || isTag(n) && /Text$/.test(lastName(n)) && !tagName(n).includes('TextInput');
        if (ts.isJsxExpression(n) && n.expression) {
          if (inText && !draws(n.expression)) {
            const isSaid = (f: string) => { const made = said.has(f) ? null : app.look(source, f, n); return said.has(f) || !!made && typeof made !== 'string' && made.source === source && !!functionAround(made.node) && !ts.isFunctionLike(made.node) && [...names(source, made.node)].every(x => said.has(x)); };
            if (![...facts(n.expression)].every(isSaid)) found.push(`${place(source, control)} does not say ${n.expression.getText().replace(/\s+/g, ' ').slice(0, 90)}`);
            return;
          }
          const made = ts.isIdentifier(n.expression) ? app.look(source, n.expression.text, n) : null;
          if (made && typeof made !== 'string' && made.source === source && draws(made.node) && !upwards(n).includes(made.node)) drawn(made.node, inText);
        }
        ts.forEachChild(n, c => drawn(c, inText));
      })(control, false);
    }
  }
  return [...new Set(found)];
}
/** What an expression shows: each name in it, without the conditions it is shown under. Of two fixed words it shows the condition. */
function facts(n: ts.Node, into = new Set<string>()): Set<string> {
  if (ts.isConditionalExpression(n)) {
    const shown = new Set([...facts(n.whenTrue), ...facts(n.whenFalse)]);
    for (const f of shown.size ? shown : facts(n.condition)) into.add(f);
    return into;
  }
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return facts(n.right, into);
  if (ts.isPropertyAccessExpression(n)) {
    if (PLAIN.test(n.name.text) || ts.isCallExpression(n.parent) && n.parent.expression === n) return facts(n.expression, into);
    return into.add(n.name.text);
  }
  if (ts.isCallExpression(n)) { if (ts.isPropertyAccessExpression(n.expression)) facts(n.expression, into); n.arguments.forEach(a => facts(a, into)); return into; }
  if (ts.isPropertyAssignment(n)) return facts(n.initializer, into);
  if (ts.isIdentifier(n)) return PLAIN.test(n.text) ? into : into.add(n.text);
  ts.forEachChild(n, c => { facts(c, into); });
  return into;
}
const draws = (n: ts.Node): boolean => isTag(n) || ts.isJsxFragment(n) || !!ts.forEachChild(n, draws);

const page = (control: string) => silentFacts(new Map([['app/page.tsx', `import { Pressable, Text } from 'react-native';\nexport default function Page({ item, busy }) { const when = day(item.start); const row = <Text>{item.city}</Text>; return ${control}; }`]]));
for (const control of [
  '<Pressable accessibilityLabel={item.title}><Text>{item.title}</Text><Text>{item.city}</Text></Pressable>',
  '<Pressable accessibilityLabel={item.title}>{row}</Pressable>',
  '<PersonLink accessibilityLabel={item.title}><Text>{item.city}</Text></PersonLink>',
  '<Pressable accessibilityLabel="Open"><Text>{when}</Text></Pressable>',
  "<Pressable accessibilityLabel={`Leave ${item.title}`}><Text>{busy ? 'Leaving…' : 'Leave'}</Text></Pressable>",
  "<Pressable accessibilityLabel='Save'>{busy ? <ActivityIndicator /> : <Text>Save</Text>}</Pressable>",
]) test(`finds ${control}`, () => assert.equal(page(control).length, 1));
for (const control of [
  '<Pressable accessibilityLabel={item.title} accessibilityValue={{ text: item.city }}><Text>{item.title}</Text><Text>{item.city}</Text></Pressable>',
  '<Pressable accessibilityLabel={item.city}>{row}</Pressable>',
  '<Pressable accessibilityLabel={`Open, ${day(item.start)}`}><Text>{when}</Text></Pressable>',
  "<Pressable accessibilityLabel='Leave' accessibilityState={{ busy }}>{busy ? <ActivityIndicator /> : <Text>{busy ? 'Leaving…' : 'Leave'}</Text>}</Pressable>",
  '<Pressable accessible={false} accessibilityLabel="Open"><Text>{item.city}</Text></Pressable>',
  '<Pressable><Text>{item.city}</Text></Pressable>',
  '<View accessibilityLabel="List"><Text>{item.city}</Text></View>',
]) test(`accepts ${control}`, () => assert.deepEqual(page(control), []));

/** Right as it is: the reason. */
const SAID_ANOTHER_WAY: Record<string, string> = {
  // An emoji or a flag beside the word that is spoken.
  'app/event/[id].tsx does not say RSVP_OPTIONS.find((o) => o.key === event.myRsvp)?.emoji': 'the answer itself is spoken',
  'app/event/[id].tsx does not say o.emoji': 'the answer itself is spoken',
  'app/availability.tsx does not say p.emoji': 'the choice itself is spoken',
  'app/featured.tsx does not say emoji': 'the category is spoken',
  "app/featured.tsx does not say CATEGORY_EMOJI[post.category] ?? '🏆'": 'the category is spoken',
  'app/meetup/[id].tsx does not say opt.emoji': 'the answer itself is spoken',
  'src/components/MeetupCardMessage.tsx does not say opt.emoji': 'the answer itself is spoken',
  'src/components/RouteBuilderSheet.tsx does not say opt.emoji': 'the kind of route is spoken',
  'src/components/visuals/StylePickerSheet.tsx does not say style.emoji': 'the style is spoken',
  'app/profile/edit/passports.tsx does not say isoToFlag(form.country.code)': 'the country is spoken',
  'app/profile/edit/passports.tsx does not say form.country.code': 'the country is spoken',
  // A short text for the eye; the label says the same in full.
  'app/map/index.tsx does not say opt.label': '"1h" is spoken as "for one hour"',
  'src/components/AvailabilityGrid.tsx does not say abbr': 'the whole date is spoken',
  'src/components/AvailabilityGrid.tsx does not say num': 'the whole date is spoken',
  'src/components/TripAvailabilitySection.tsx does not say opt.label': 'the same words without the sign before them',
  'src/components/compass/CompassRemembers.tsx does not say f.label': 'a longer name of the same filter',
  'src/components/discovery/DiscoveryCategoryTab.tsx does not say opt.label': '"2 km" is spoken as "Within 2 kilometers", "4+" as "4 stars or higher"',
  'src/components/gems/GemContributeSection.tsx does not say action.label': 'the whole sentence is spoken',
  'src/components/layover/LayoverJourneyCard.tsx does not say label': 'each button is given a longer name of its own',
  'src/components/layover/LayoverPeopleSection.tsx does not say initials(b.displayName, null)': 'the name is spoken',
  'src/components/layover/LayoverSafeReturnCard.tsx does not say headline.actionLabel.toUpperCase()': 'always "Return to airport", and that is in the label',
  'src/components/media/GemsItemOverlay.tsx does not say label': 'a sign, "↑" or "⋯"',
  "src/components/ui/MediaSourceSheet.tsx does not say Platform.OS === 'web' ? 'Choose file' : 'Photo Library'": '"from library" is in the label',
  'app/telegraph/new.tsx does not say fallbackInitials({ name: recipient.name, handle: recipient.handle ?? undefined })': 'the name is spoken',
  'src/components/PassportHero.tsx does not say initials': 'the picture of the person, whose name is a text under it',
  "src/components/discovery/DiscoveryCategoryTab.tsx does not say nearestPending ? '📍 Locating…' : label": 'a longer name of the same order, "Nearest, locating" too',
  "src/components/place/PlaceInfoSection.tsx does not say todayEntry ? `${DAY_SHORT[today]}: ${todayEntry.open} – ${todayEntry.close}` : 'Hours not ": 'the same with the whole name of the day',
  "src/features/capture-stamps/RecordingStamp.tsx does not say stamp.code.replace(/^PV-([0-9A-F]{32})$/, (_full, digits: string) => 'PV-' + digits.match(": 'the code is in the label, without the spaces',
  // Left out on purpose.
  "src/components/calls/ActiveCallPill.tsx does not say reconnecting ? 'Reconnecting…' : fmtElapsed(elapsedSec)": 'the running time would be read out anew every second; "Reconnecting…" is said',
  // Said, only not by the same name.
  "src/features/telegraph/coordination/CoordinationPanel.tsx does not say safeReturnChecking ? SAFE_RETURN_CHECKING : 'Set up Safe Return'": 'busy says it, and the text is a live region',
  'src/components/stamps/StampButton.tsx does not say visualCount ?? UNREAD_COUNT_MARK': 'spokenCount says "Count unavailable"',
  'src/features/trips/crew/CrewMemberCard.tsx does not say line': 'presenceAccessibleLabel has it in the label',
  'app/hashtag/[slug].tsx does not say timeAgo(item.createdAt)': 'the button of the post right under it says when it was written',
  'app/media-viewer/[id].tsx does not say UNREAD_COUNT_MARK': 'spokenCount says "Count unavailable"',
  'src/components/media/WatchItemOverlay.tsx does not say UNREAD_COUNT_MARK': 'spokenCount says "Count unavailable"',
  'src/components/cards/PlaceCard.tsx does not say primaryAction.label': 'a button inside the card, offered as an accessibility action',
  'src/components/map/LivePulseCard.tsx does not say r': 'all reasons are in the value',
};

test('no control of the app keeps a value it draws to itself', () => {
  const found = silentFacts(appSources()), known = (l: string) => l.replace(/:\d+/, '');
  assert.deepEqual(found.filter(l => !SAID_ANOTHER_WAY[known(l)]), [], 'Put it into the accessibilityValue, or the label when it is part of the name.');
  assert.deepEqual(Object.keys(SAID_ANOTHER_WAY).filter(k => !found.some(l => known(l) === k)), [], 'This is no longer found: take it off the list.');
});
