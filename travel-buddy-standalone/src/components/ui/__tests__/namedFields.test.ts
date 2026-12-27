/**
 * A placeholder names a text field only while the field is empty. Once something is typed, VoiceOver and TalkBack read
 * the value alone, and nobody can tell the city from the note. This reads the sources and finds each text field without
 * an `accessibilityLabel`. A component that hands its props on to the field asks its caller for the name, so there the
 * caller is looked at. Not seen: whether a name that is made while the app runs is empty.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { appSources, attribute, isTag, place, readApp, tagName, upwards, type Made, type Source, type Tag } from './appTree.ts';

const NAME = ['accessibilityLabel', 'aria-label', 'accessibilityLabelledBy', 'aria-labelledby'];
const written = (n: Tag) => (ts.isJsxElement(n) ? n.openingElement : n).attributes.properties;
/** What the attribute is given, without braces and without a comment beside it; an empty text is nothing. */
const given = (a: ts.JsxAttribute | undefined) => ((i) => (i && ts.isJsxExpression(i) ? i.expression : i))(a?.initializer)?.getText().replace(/^(['"`])\s*\1$/, '') ?? '';

export function namelessFields(sources: Map<string, string>): string[] {
  const app = readApp(sources), found: string[] = [], asked = new Map<ts.Node, string[]>();

  /** The props of the component this tag is written in: each by its name, and those handed on together (`...rest`). */
  function propsAround(n: ts.Node) {
    const component = upwards(n).filter(ts.isFunctionLike).pop(), first = component?.parameters[0]?.name;
    const one = new Set<string>(), all = new Set<string>();
    if (first && ts.isIdentifier(first)) all.add(first.text);
    else if (first && ts.isObjectBindingPattern(first)) for (const e of first.elements) if (!e.initializer) (e.dotDotDotToken ? all : one).add(e.name.getText()); // `label = 'Reason'` needs no caller
    return { one, all };
  }
  /** What this tag still needs from its caller for a name: `null` when it has one or is no field, `[]` when nobody can give it. */
  function lacks(source: Source, n: Tag): string[] | null {
    const made = app.look(source, tagName(n), n);
    const names = made === 'TextInput' || /(^|\.)TextInput$/.test(tagName(n)) ? NAME : made && typeof made !== 'string' ? asksFor(made) : [];
    if (!names.length) return null;
    const { one, all } = propsAround(n), needs: string[] = [];
    for (const name of names) {
      const value = given(attribute(n, name)); if (!value || /^(undefined|null)$/.test(value)) continue;
      const [object, prop] = value.split('.');
      if (one.has(value)) needs.push(value);
      else if (prop && all.has(object!) && value === `${object}.${prop}`) needs.push(prop);
      else return null;
    }
    if (written(n).some(a => ts.isJsxSpreadAttribute(a) && all.has(a.expression.getText()))) needs.push(...names);
    return [...new Set(needs)];
  }
  function asksFor(made: Made): string[] {
    const known = asked.get(made.node); if (known) return known;
    const needs = new Set<string>();
    asked.set(made.node, []);
    if (ts.isFunctionLike(made.node) || ts.isCallExpression(made.node)) (function visit(n: ts.Node) { // a call: `memo(…)`, `forwardRef(…)`
      if (isTag(n)) for (const name of lacks(made.source, n) ?? []) needs.add(name);
      ts.forEachChild(n, visit);
    })(made.node);
    asked.set(made.node, [...needs]); return [...needs];
  }

  for (const file of sources.keys()) {
    if (!file.endsWith('.tsx')) continue;
    const source = app.load(file);
    (function visit(n: ts.Node) {
      if (isTag(n) && lacks(source, n)?.length === 0) found.push(`${place(source, n)} <${tagName(n)}> ${given(attribute(n, 'placeholder')) || 'without a placeholder'}`);
      ts.forEachChild(n, visit);
    })(source.tree);
  }
  return found;
}

const page = (field: string) => namelessFields(new Map(Object.entries({
  'app/page.tsx': `import { TextInput } from 'react-native'; import * as RN from 'react-native'; import { Box, Labelled, Search, Mention } from '../src/fields.tsx';\nexport default function Page({ city }) { return ${field}; }`,
  'src/fields.tsx': `import { TextInput } from 'react-native';
    export function Box({ style, ...rest }) { return <TextInput {...rest} style={style} />; }
    export function Labelled({ label, value }) { return <TextInput accessibilityLabel={label} value={value} />; }
    export function Search({ placeholder }) { return <TextInput accessibilityLabel={placeholder ?? 'Search'} placeholder={placeholder} />; }
    export function Mention({ value, ...rest }) { return <TextInput value={value} accessibilityLabel={rest.placeholder /* it stays */} {...rest} />; }`,
})));
for (const field of ['<TextInput placeholder="City" />', '<RN.TextInput value={city} />', '<TextInput accessibilityLabel="" />', '<TextInput accessibilityLabel={undefined} />', '<Box placeholder="City" />', '<Labelled value={city} />', '<Mention value={city} />'])
  test(`finds ${field}`, () => assert.deepEqual(page(field).map(l => l.split(' ')[0]), ['app/page.tsx:2']));
for (const field of ['<TextInput accessibilityLabel="City" />', '<TextInput accessibilityLabel={`Stop ${city}`} />', '<Box accessibilityLabel="City" />', '<Labelled label="City" />', '<Search />', '<Mention placeholder="City" />'])
  test(`accepts ${field}`, () => assert.deepEqual(page(field), []));

test('every text field of the app has a name that stays when it is filled', () => {
  assert.deepEqual(namelessFields(appSources()), [], 'Give it an accessibilityLabel: the words above the field, or what the placeholder asks for.');
});
