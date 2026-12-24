/**
 * A person never reads a code. What the server, the phone or a library says about a failure ("feature_disabled",
 * "HTTP 404", "Load failed") goes through `errorCopy(text, "The page's own sentence.")` before it is shown or read
 * aloud. This follows every text on the screen back to where it comes from and finds the ones that skip it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources } from './appTree.ts';
import { readWords, type End } from './appWords.ts';
import { staffErrorCopy } from '../../../lib/errorCopy.ts'; import { englishOf, sourceInEnglish } from '../../../i18n/testing/sourceInEnglish.ts';

const OF_AN_ERROR = /^(message|error|detail|details|reason|statusText|code|errorKind|error_description|msg|hint)$/;
const SAID = /^(title|placeholder|accessibilityLabel|accessibilityHint|label|headerTitle|tabBarLabel)$/;
const STAFF = /^app\/admin\/|^src\/(?:screens|components)\/admin\/|\(rent-a-buddy\)\/admin\/|^src\/components\/rentabuddy\/BookingRefundPanel\.tsx$/;

/** Not an error, although it is called `message` or `reason`: what somebody wrote, or the subject of the page itself. */
const CONTENT: Record<string, string> = {
  'app/(rent-a-buddy)/index.tsx info.message': 'the server describes the city',
  'app/(tabs)/ai.tsx rec.message': 'the answer of Compass',
  'app/admin/user-stamps.tsx d.reason': 'why a stamp was or was not given',
  'app/u/[username].tsx d.reason': 'why this person is suggested',
  'src/components/TelegraphRecommendationCard.tsx rec.reason': 'why this place is recommended',
  'src/components/rentabuddy/RabGateRefusalState.tsx refusal.gate': 'names the switch for whoever runs the app',
  'src/features/passport/CompassRemembersScreen.tsx r.data.message': 'what was done, on success',
  'src/features/telegraph/safety/SafetyModeBar.tsx data.reason': 'what the person who asked for help wrote',
  "src/features/trips/planning/itineraryProposal.ts 'unreadable'": 'compared by blockWords, never shown',
};

function isCode(written: string): boolean {
  const text = written.replace(/https?:\/\/\S*/g, '');
  if (!/[a-z]/i.test(text) || /^[A-Z][a-z]+[.…]?$|^[A-Z]{2}$|^[A-Z]\S*(?: \S+){2,}[.!?…]$/.test(text)) return false; // "Saved", a country, a sentence
  return staffErrorCopy(text, '\0') !== text.trim() || /\b(?:not |un)(?:configured|authenticated)\b|\b(?:HTTP|API) 500\b/i.test(text);
}

/** A single word ("full", "PLACES") looks like a code. In a language file it is one that people read. */
function ownWord(n: ts.StringLiteral, asWritten: Map<string, string>): boolean {
  const tree = n.getSourceFile(), line = asWritten.get(tree.fileName)?.split('\n')[tree.getLineAndCharacterOfPosition(n.getStart()).line] ?? '';
  return /^(?:[a-z]+|[A-Z]+)$/.test(n.text) && [...line.matchAll(/\btr\('([\w.]+)'/g)].some(([, key]) => englishOf(key!) === n.text);
}

/** Whether the way back ended at a text that nobody wrote for a person. */
function raw(end: End, asWritten: Map<string, string>): boolean {
  if (end.kind === 'caught') return !end.path.length || OF_AN_ERROR.test(end.path[0]!) || /^(name|stack)$/.test(end.path[0]!);
  if (end.kind === 'outside') return end.path.length === 1 ? OF_AN_ERROR.test(end.path[0]!) : end.path.length === 2 && end.path[0] === 'error';
  if (end.kind !== 'written' || !end.failure || end.part) return false;
  const n = end.node as ts.StringLiteral | ts.TemplateExpression;
  return ts.isTemplateExpression(n) ? n.head.text !== '' && isCode(n.head.text + n.templateSpans.map(s => `500${s.literal.text}`).join('')) : isCode(end.said ?? n.text) && !ownWord(n, asWritten);
}

export function rawErrors(sources: Map<string, string>, asWritten: Map<string, string>): string[] {
  const words = readWords(sources), found = new Set<string>();
  function say(n: ts.Node | undefined, how: string) {
    for (const end of n ? words.follow(n, [], null) : []) {
      if (!raw(end, asWritten)) continue;
      const own = `${end.node.getSourceFile().fileName} ${end.node.getText()}`, shown = words.where(n!);
      const via = Object.keys(CONTENT).find(c => c === own || end.met?.some(m => `${m.getSourceFile().fileName} ${m.getText()}` === c));
      if (via) used.add(via); else found.add(`${shown} ${how} what ${words.where(end.node)} got`);
    }
  }
  for (const file of words.files) (function visit(n: ts.Node) {
    if (ts.isJsxExpression(n) && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) say(n.expression, 'shows');
    if (ts.isJsxAttribute(n) && SAID.test(n.name.getText()) && n.initializer && ts.isJsxExpression(n.initializer)) say(n.initializer.expression, 'says');
    if (ts.isCallExpression(n)) {
      const call = n.expression.getText();
      if (/^(Alert\.alert|showAlert|alert|window\.alert)$/.test(call)) for (const text of n.arguments.slice(0, 2)) say(text, 'shows');
      if (/announceForAccessibility(WithOptions)?(\?\.)?$|^ToastAndroid\.show$/.test(call)) say(n.arguments[0], 'says');
      if (/^staffErrorCopy$/.test(call) && !STAFF.test(file)) found.add(`${words.where(n)} keeps the staff's words on a page for everybody`);
    }
    ts.forEachChild(n, visit);
  })(words.app.load(file).tree);
  return [...found].sort();
}
const used = new Set<string>();

const LIB = 'export function errorCopy(value, fallback, unanswered) { return value ?? fallback; } export function staffErrorCopy(value, fallback) { return value; }';
const rawIn = (files: Record<string, string>) => rawErrors(new Map(Object.entries(files).map(([file, text]) => [file, sourceInEnglish(text)])), new Map(Object.entries(files)));
const page = (text: string, more: Record<string, string> = {}) => rawIn({
  'app/page.tsx': `import { Alert, Text } from 'react-native'; import { errorCopy } from '../src/lib/errorCopy.ts'; import { load } from '../src/services/load.ts'; import { isolate, tr } from '../src/i18n/core.ts';\n${text}`,
  'src/i18n/core.ts': 'export const isolate = (value) => `(${value})`;',
  'src/lib/errorCopy.ts': LIB,
  'src/services/load.ts': "export async function load() { const res = await fetch('/x'); const body = await res.json(); if (!res.ok) return { ok: false, message: body.message ?? `API ${res.status}` }; return { ok: true, data: body }; }",
  ...more,
});
const SEEN: Record<string, string> = {
  'an error that was caught, through a state': 'export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(x.message)); return <Text>{e}</Text>; }',
  'the whole error as a text': 'export default function P() { const [e, setE] = useState(null); const go = async () => { try { await load(); } catch (x) { setE(String(x)); } }; return <Text>{e}</Text>; }',
  'the answer of a service': "export default function P() { const [s, setS] = useState({ kind: 'loading' }); const go = async () => { const r = await load(); if (!r.ok) setS({ kind: 'error', message: r.message }); }; return <Text>{s.message ?? 'Failed'}</Text>; }",
  'in a dialog': "const go = async () => { const r = await load(); Alert.alert('Not saved', r.message ?? 'Try again.'); };",
  'inside a longer text': 'export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(x)); return <Text>{`Could not load: ${e?.message}`}</Text>; }',
  'handed to another component': 'function Box({ text }) { return <Text>{text}</Text>; } export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(x.message)); return <Box text={e} />; }',
  'read aloud': 'export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(x.message)); return <Text accessibilityLabel={e}>!</Text>; }',
  'a code of our own': "export default function P() { const [error, setError] = useState(null); const go = () => setError('feature_disabled'); return <Text>{error}</Text>; }",
  'a value in a text of the language file': "export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(x.message)); return <Text>{tr('gems.trailsCouldntBeLoaded', { detail: e })}</Text>; }",
  'a value in a text found by its key': "const SAY = { trails: 'gems.trailsCouldntBeLoaded' }; const go = (what) => load().catch((x) => Alert.alert('Not loaded', tr(SAY[what], { detail: x.message })));",
  'handed on by a helper of the languages': "const go = () => load().catch((x) => Alert.alert('Not loaded', isolate(x.message)));",
  'a list of them, handed on one by one': "const listOf = (...texts) => texts.map(isolate).join(', '); const go = () => load().catch((x) => Alert.alert('Not loaded', listOf('Page', x.message)));",
  'a code as the sentence of the page': "export default function P() { const [error, setError] = useState(null); const go = () => load().catch((x) => setError(errorCopy(x, 'load_failed'))); return <Text>{error}</Text>; }",
};
const FINE: Record<string, string> = {
  'put into words where it is kept': "export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(errorCopy(x, 'Not loaded.'))); return <Text>{e}</Text>; }",
  'put into words where it is shown': "export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(x.message)); return <Text>{errorCopy(e, 'Not loaded.')}</Text>; }",
  'only compared': "export default function P() { const [e, setE] = useState(null); const go = () => load().catch((x) => setE(x.code)); return <Text>{e === 'gone' ? 'This is gone.' : 'Not loaded.'}</Text>; }",
  'only logged': "export default function P() { const go = () => load().catch((x) => console.warn(x.message)); return <Text>Page</Text>; }",
  'our own sentence': "export default function P() { const [error, setError] = useState(null); const go = () => setError('Choose a date first'); return <Text>{error}</Text>; }",
  'a single word of the language file': "const REFUSED = { full: tr('itinerary.refusedFull') }; export default function P() { return <Text>{REFUSED[kind]}</Text>; }",
  'the other kind of answer': "const ask = (x) => (x ? { state: 'refused', detail: 'Only the crew can vote.' } : { state: 'unavailable', detail: 'HTTP 503' }); export default function P() { const r = ask(1); return <Text>{r.state === 'refused' ? r.detail : 'No reply.'}</Text>; }",
};
for (const [what, text] of Object.entries(SEEN)) test(`finds ${what}`, () => assert.equal(page(text).length, 1, page(text).join('\n')));
for (const [what, text] of Object.entries(FINE)) test(`accepts ${what}`, () => assert.deepEqual(page(text), []));
test("finds the staff's words on another page", () => assert.equal(page("import { staffErrorCopy } from '../src/lib/errorCopy.ts'; export const say = (x) => staffErrorCopy(x, 'No.');").length, 1));

test('no page shows or reads aloud a raw error', () => {
  assert.deepEqual(rawErrors(appSources(), appSources(true)), [], 'Show errorCopy(value, "What this page could not do.") instead.');
  assert.deepEqual(Object.keys(CONTENT).filter(c => !used.has(c)), [], 'no longer needed in CONTENT');
});
