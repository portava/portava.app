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
  const app = readApp(sources), names = namesIn(app), found: string[] = [];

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
            if (!allSaid(app, source, n.expression, said)) found.push(`${place(source, control)} does not say ${n.expression.getText().replace(/\s+/g, ' ').slice(0, 90)}`);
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
/** The names a value is made of: the last part of `item.city`, `city`, and those of a `const` of the same component. */
function namesIn(app: ReturnType<typeof readApp>) {
  return function names(source: Source, n: ts.Node, into = new Set<string>(), seen = new Set<ts.Node>()): Set<string> {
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
  };
}
/** Every name an expression shows is among the said ones, directly or through a `const` of the component. */
function allSaid(app: ReturnType<typeof readApp>, source: Source, shown: ts.Node, said: Set<string>): boolean {
  return [...facts(shown)].every(f => { const made = said.has(f) ? null : app.look(source, f, shown); return said.has(f) || !!made && typeof made !== 'string' && made.source === source && !!functionAround(made.node) && !ts.isFunctionLike(made.node) && [...namesIn(app)(source, made.node)].every(x => said.has(x)); });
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

/** The components that hand the name they are given to the control itself, and what each of them draws in it. */
const ROWS: Record<string, string[]> = {
  'src/components/ui/SheetParts.tsx SheetRow': ['label', 'sub', 'value'],
  'src/components/ui/SheetTicket.tsx SheetTicket': ['title', 'sub', 'note', 'failure'],
};
/** Whoever gives one of them a name of its own says in it, in the value or in the hint everything it draws, a fixed sentence too, and that it is busy. */
export function unsaidParts(sources: Map<string, string>): { named: number; found: string[] } {
  const app = readApp(sources), names = namesIn(app), found: string[] = []; let named = 0;
  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) { if (isTag(n)) look(n); ts.forEachChild(n, visit); })(source.tree);

    function look(n: Tag) {
      const made = app.look(source, tagName(n), n); if (!made || typeof made === 'string' || !ts.isFunctionDeclaration(made.node)) return;
      const drawn = ROWS[`${made.source.file} ${made.node.name?.text}`]; if (!drawn) return;
      if ((ts.isJsxElement(n) ? n.openingElement : n).attributes.properties.some(ts.isJsxSpreadAttribute)) { found.push(`${place(source, n)} hands on properties that cannot be read here`); return; }
      if (!LABEL.some(l => attribute(n, l))) return;
      named++;
      const said = new Set<string>(), words: string[] = [];
      for (const name of [...LABEL, 'accessibilityValue', 'aria-valuetext', 'accessibilityHint']) { const a = attribute(n, name)?.initializer; if (a) { names(source, a, said); words.push(...sentences(a)); } }
      const isSaid = (shown: ts.Node) => allSaid(app, source, shown, said) && sentences(shown).every(w => words.some(x => x.toLowerCase().includes(w.toLowerCase())));
      for (const part of drawn) for (const shown of eitherOf(attribute(n, part)?.initializer)) if (!isSaid(shown)) found.push(`${place(source, n)} does not say its ${part}: ${shown.getText().replace(/\s+/g, ' ').slice(0, 90)}`);
      if (attribute(n, 'busy') && !/\bbusy\b/.test(attribute(n, 'accessibilityState')?.initializer?.getText() ?? '')) found.push(`${place(source, n)} does not say that it is busy`);
    }
  }
  return { named, found };
}
/** What may stand there: both sides of a choice, without the condition. */
function eitherOf(n: ts.Node | undefined): ts.Node[] {
  if (!n || ts.isJsxExpression(n) && !n.expression || n.kind === ts.SyntaxKind.NullKeyword || n.getText() === 'undefined') return [];
  if (ts.isJsxExpression(n) || ts.isParenthesizedExpression(n)) return eitherOf(n.expression);
  if (ts.isConditionalExpression(n)) return [...eitherOf(n.whenTrue), ...eitherOf(n.whenFalse)];
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return eitherOf(n.right);
  if (ts.isBinaryExpression(n) && (n.operatorToken.kind === ts.SyntaxKind.BarBarToken || n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) return [...eitherOf(n.left), ...eitherOf(n.right)];
  return [n];
}
/** The fixed words in an expression. */
function sentences(n: ts.Node, into: string[] = []): string[] {
  if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddleOrTemplateTail(n)) { if (/\p{L}/u.test(n.text)) into.push(n.text.trim()); } else ts.forEachChild(n, c => { sentences(c, into); });
  return into;
}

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

const sheet = (row: string) => unsaidParts(new Map([
  ['src/components/ui/SheetParts.tsx', 'export function SheetRow(props) { return null; }'], ['src/components/ui/SheetTicket.tsx', 'export function SheetTicket(props) { return null; }'],
  ['app/page.tsx', `import { SheetRow } from '../src/components/ui/SheetParts.tsx';\nimport { SheetTicket } from '../src/components/ui/SheetTicket.tsx';\nexport default function Page({ item, busy, ...rest }) { const when = day(item.start); return ${row}; }`],
]));
for (const row of [
  '<SheetRow label={item.title} sub={item.city} accessibilityLabel={item.title} />',
  '<SheetRow label={item.title} value={item.price} accessibilityLabel={`Open ${item.title}`} accessibilityValue={{ text: item.city }} />',
  '<SheetRow label="Save" sub="Nobody else sees it" accessibilityLabel="Save" />',
  '<SheetRow label={item.title} accessibilityLabel="Open" />',
  '<SheetRow label="Save" busy={busy} accessibilityLabel="Save" />',
  '<SheetRow label={item.title} {...rest} />',
  '<SheetTicket title={item.title} sub={when} accessibilityLabel={item.title} />',
  "<SheetTicket title={item.title} note={item.added ? 'Already added' : null} accessibilityLabel={item.title} />",
  "<SheetTicket title={item.title} failure={item.error} accessibilityLabel={item.title} accessibilityValue={{ text: item.city }} />",
]) test(`finds ${row}`, () => assert.equal(sheet(row).found.length, 1));
for (const row of [
  '<SheetRow label={item.title} sub={item.city} />',
  '<SheetRow label={item.title} sub={item.city} accessibilityLabel={`Share to ${item.title}`} accessibilityValue={{ text: item.city }} />',
  '<SheetRow label="Save" sub="Nobody else sees it" accessibilityLabel="Save" accessibilityHint="Nobody else sees it" busy={busy} accessibilityState={{ busy }} />',
  '<SheetTicket title={item.title} sub={when} accessibilityLabel={`${item.title}, ${day(item.start)}`} />',
  "<SheetTicket title={item.title} note={item.added ? 'Already added' : null} accessibilityLabel={[item.title, item.added && 'Already added'].filter(Boolean).join(', ')} />",
]) test(`accepts ${row}`, () => assert.deepEqual(sheet(row).found, []));

/** Right as it is: the reason. */
const SAID_ANOTHER_WAY: Record<string, string> = {
  'app/(rent-a-buddy)/my-bookings.tsx does not say row.status': '`spoken(row)` says the day, the time, the service, the city, the length, the group and the status',
  "app/(rent-a-buddy)/my-bookings.tsx does not say [row.service, row.facts].filter(Boolean).join(' · ')": '`spoken(row)` says the day, the time, the service, the city, the length, the group and the status',
  'app/(rent-a-buddy)/my-bookings.tsx does not say row.city': '`spoken(row)` says the day, the time, the service, the city, the length, the group and the status',
  'app/(rent-a-buddy)/saved.tsx does not say rating.stars': '`spokenFacts(buddy)` says the rating and its reviews',
  'app/(rent-a-buddy)/saved.tsx does not say rating.count': '`spokenFacts(buddy)` says the rating and its reviews',
  "app/(rent-a-buddy)/saved.tsx does not say rating.count === 1 ? 'review' : 'reviews'": '`spokenFacts(buddy)` says the rating and its reviews',
  'src/components/ui/SheetParts.tsx does not say label': 'whoever gives a SheetRow a name of its own gives its small print as the value too (checked below); without one its words are read',
  'src/components/ui/SheetParts.tsx does not say sub': 'whoever gives a SheetRow a name of its own gives its small print as the value too (checked below); without one its words are read',
  'src/components/ui/SheetParts.tsx does not say value': 'whoever gives a SheetRow a name of its own gives its small print as the value too (checked below); without one its words are read',
  'src/components/ui/SheetTicket.tsx does not say title': 'whoever gives a SheetTicket a name of its own says the rest in it or in its value (checked below); without one its words are read',
  'src/components/ui/SheetTicket.tsx does not say sub': 'whoever gives a SheetTicket a name of its own says the rest in it or in its value (checked below); without one its words are read',
  'src/components/ui/SheetTicket.tsx does not say note': 'whoever gives a SheetTicket a name of its own says the rest in it or in its value (checked below); without one its words are read',
  'src/components/ui/SheetTicket.tsx does not say failure': 'whoever gives a SheetTicket a name of its own says the rest in it or in its value (checked below); without one its words are read',
  // An emoji or a flag beside the word that is spoken.
  'app/profile/edit/passports.tsx does not say isoToFlag(form.country.code)': 'the country is spoken',
  'app/profile/edit/passports.tsx does not say form.country.code': 'the country is spoken',
  // A short text for the eye; the label says the same in full.
  "app/(auth)/sign-in.tsx does not say bothProviders ? 'Apple' : 'Continue with Apple'": '"Apple" is spoken as "Continue with Apple"',
  "app/(auth)/sign-in.tsx does not say bothProviders ? 'Google' : 'Continue with Google'": '"Google" is spoken as "Continue with Google"',
  'app/map/index.tsx does not say opt.label': '"1h" is spoken as "for one hour"',
  'src/components/AvailabilityGrid.tsx does not say abbr': 'the whole date is spoken',
  'src/components/AvailabilityGrid.tsx does not say num': 'the whole date is spoken',
  'src/components/TripAvailabilitySection.tsx does not say opt.label': 'the same words without the sign before them',
  'src/components/compass/CompassRemembers.tsx does not say f.label': 'a longer name of the same filter',
  'src/components/discovery/DiscoveryCategoryTab.tsx does not say opt.label': '"2 km" is spoken as "Within 2 kilometers", "4+" as "4 stars or higher"',
  'src/components/gems/GemContributeSection.tsx does not say action.label': 'the whole sentence is spoken',
  'src/components/layover/LayoverJourneyCard.tsx does not say label': 'each button is given a longer name of its own',
  'src/components/layover/LayoverPeopleSection.tsx does not say initials(b.displayName, null)': 'the name is spoken',
  'src/components/layover/LayoverSafeReturnCard.tsx does not say headline.actionLabel': '"Return to airport" or "Close my plan", and either is in the label',
  "src/components/ui/MediaSourceSheet.tsx does not say Platform.OS === 'web' ? 'Choose file' : 'Photo Library'": '"from library" is in the label',
  'app/telegraph/new.tsx does not say fallbackInitials({ name: recipient.name, handle: recipient.handle ?? undefined })': 'the name is spoken',
  "src/features/capture-stamps/RecordingStamp.tsx does not say stamp.code.replace(/^PV-([0-9A-F]{32})$/, (_full, digits: string) => 'PV-' + digits.match(": 'the code is in the label, without the spaces',
  // One thing for a screen reader only where it holds no button, and then its label is the title.
  'src/components/passport/PassportEmpty.tsx does not say title': 'the label is the title',
  'src/components/passport/PassportEmpty.tsx does not say action.label': 'with a button it is not one thing, and the button says its own name',
  // Drawn in pieces, and spoken as one line.
  'src/features/roam/roamLook.tsx does not say until': 'the end is in the label, with its whole date',
  'src/components/events/EventStub.tsx does not say day': 'the whole date is spoken',
  "src/components/events/EventStub.tsx does not say [until, zone].filter(Boolean).join(' · ')": 'the end is in the label, and the zone stands beside the hour there',
  'src/components/meetups/MeetupTicket.tsx does not say day': 'whenLine says the whole date',
  'src/components/meetups/MeetupTicket.tsx does not say block': 'whenLine says the part of the day',
  "src/components/meetups/MeetupTicket.tsx does not say [hours, at ? null : 'date TBD'].filter(Boolean).join(' · ')": 'whenLine says the hours and that there is no date',
  'src/components/events/StepKit.tsx does not say value ?? empty': 'the label names the tile together with its value, or says the same request',
  // Left out on purpose.
  "src/components/calls/ActiveCallPill.tsx does not say reconnecting ? 'Reconnecting…' : fmtElapsed(elapsedSec)": 'the running time would be read out anew every second; "Reconnecting…" is said',
  // Said, only not by the same name.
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
test('whoever gives a SheetRow or a SheetTicket a name of its own says all that it draws', () => {
  const { named, found } = unsaidParts(appSources());
  assert.ok(named >= 20, `only ${named} rows and tickets with a name of their own were found: the check no longer sees them`);
  assert.deepEqual(found, [], 'Put it into the accessibilityValue, or the label when it is part of the name.');
});
