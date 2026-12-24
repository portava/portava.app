/**
 * check:translations over a small app of its own: green as it stands, and red for each thing it promises to catch.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts');
const load = (file: string) => import(pathToFileURL(path.join(SCRIPTS, file)).href);
let check: (root: string) => { problems: string[] };
let findAppTexts: (file: ts.SourceFile) => { text: string }[];
before(async () => {
  ({ check } = await load('check-translations.mjs'));
  ({ findAppTexts } = await load('lib/find-app-texts.mjs'));
});

const made: string[] = [];
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const catalog = (ns: string, body: string) => `export const ${ns} = { ${body} };\n`;
const GOOD: Record<string, string> = {
  'app/trip.tsx': "export const Trip = ({ n, who }) => <Text title={tr('trip.hello', { who })}>{tr('trip.photos', { count: n })}</Text>;",
  'src/i18n/catalogs/en/index.ts': "import { trip } from './trip.ts';",
  'src/i18n/catalogs/en/trip.ts': catalog('trip', "hello: 'Hello {who}', photos: { one: '{count} photo', other: '{count} photos' }"),
  'src/i18n/catalogs/vi/index.ts': "import { trip } from './trip.ts';",
  'src/i18n/catalogs/vi/trip.ts': catalog('trip', "hello: 'Chào {who}', photos: { other: '{count} ảnh' }"),
  'src/i18n/catalogs/ar/index.ts': "import { trip } from './trip.ts';",
  'src/i18n/catalogs/ar/trip.ts': catalog('trip', "hello: 'مرحبا {who}', photos: { zero: 'لا صور', one: 'صورة', two: 'صورتان', few: '{count} صور', many: '{count} صورة', other: '{count} صورة' }"),
};
function problemsOf(changes: Record<string, string> = {}): string[] {
  const root = mkdtempSync(path.join(tmpdir(), 'translations-'));
  made.push(root);
  for (const [file, text] of Object.entries({ ...GOOD, ...changes })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return check(root).problems;
}
const baseline = (files: Record<string, number>) => ({ 'scripts/UNTRANSLATED_TEXTS_BASELINE.json': JSON.stringify({ files }) });

describe('check:translations', () => {
  it('is content with an app whose texts are all translated', () => {
    assert.deepEqual(problemsOf(), []);
  });

  it('fails on a new text in the code, and when a cleanup is not recorded', () => {
    const page = { 'app/new.tsx': 'export const New = () => <Text>Nothing here yet</Text>;' };
    assert.match(problemsOf(page).join(), /app\/new\.tsx: 1 English text.*0 allowed.*"Nothing here yet"/s);
    assert.deepEqual(problemsOf({ ...page, ...baseline({ 'app/new.tsx': 1 }) }), []);
    assert.match(problemsOf({ ...page, ...baseline({ 'app/new.tsx': 2 }) }).join(), /1 left of 2/);
    assert.match(problemsOf(baseline({ 'app/gone.tsx': 1 })).join(), /app\/gone\.tsx: 0 left of 1/);
  });

  it('leaves staff screens alone, and a line that says why its string is no text', () => {
    assert.deepEqual(problemsOf({ 'app/admin/reports.tsx': 'export const R = () => <Text>Open cases</Text>;' }), []);
    const value = "export const same = (label: string) => ({ label: 'Hidden Gems' })";
    assert.equal(problemsOf({ 'src/a.ts': `${value};` }).length, 1);
    assert.deepEqual(problemsOf({ 'src/a.ts': `${value}; // i18n-ignore: the server's own name for the category` }), []);
    assert.equal(problemsOf({ 'src/a.ts': `${value}; // i18n-ignore:` }).length, 1, 'a reason is required');
  });

  it('fails on a translation that is missing, empty, or has other placeholders', () => {
    const vi = (body: string) => problemsOf({ 'src/i18n/catalogs/vi/trip.ts': catalog('trip', body) }).join();
    assert.match(vi("photos: { other: '{count} ảnh' }"), /vi trip\.hello is missing: "Hello \{who\}"/);
    assert.match(vi("hello: ' ', photos: { other: '{count} ảnh' }"), /vi trip\.hello is empty/);
    assert.match(vi("hello: 'Chào {ten}', photos: { other: '{count} ảnh' }"), /vi trip\.hello needs the placeholders \[who\], has \[ten\]/);
    assert.match(vi("hello: 'Chào {who}', photos: { other: '{count} ảnh' }, old: 'Cũ'"), /translates a text English does not have/);
    assert.match(vi("hello: 'Chào {who}', photos: '{count} ảnh'"), /English has plural forms, the translation has none/);
  });

  it('fails when a language lacks one of its own plural forms or has a foreign one', () => {
    const arabic = GOOD['src/i18n/catalogs/ar/trip.ts'];
    assert.match(problemsOf({ 'src/i18n/catalogs/ar/trip.ts': arabic.replace("two: 'صورتان', ", '') }).join(), /ar trip\.photos lacks the plural form two/);
    assert.match(problemsOf({ 'src/i18n/catalogs/vi/trip.ts': catalog('trip', "hello: 'Chào {who}', photos: { one: '1 ảnh', other: '{count} ảnh' }") }).join(), /vi has no plural form "one"/);
  });

  it('fails on a text nothing uses and on a language file that is not included', () => {
    assert.match(problemsOf({ 'app/trip.tsx': "export const t = tr('trip.hello', { who });" }).join(), /en trip\.photos is used nowhere/);
    assert.match(problemsOf({ 'src/i18n/catalogs/ar/index.ts': '' }).join(), /ar\/index\.ts does not include trip/);
  });
});

describe('what counts as a text in the code', () => {
  const found = (code: string) => findAppTexts(ts.createSourceFile('a.tsx', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)).map((one) => one.text);

  it('is what a person reads or hears, however it gets there', () => {
    assert.deepEqual(found('<Text>\n  Save\n  this place\n</Text>'), ['Save this place']);
    assert.deepEqual(found("<Text>{busy ? 'Saving…' : 'Save'}</Text>"), ['Saving…', 'Save']);
    assert.deepEqual(found('<Text>It&apos;s {day}</Text>'), ["It's "]);
    assert.deepEqual(found('<Row title="Help &amp; Navigation" />'), ['Help & Navigation']);
    assert.deepEqual(found('<Row accessibilityLabel={`Remove ${name}`} />'), ['Remove {}']);
    assert.deepEqual(found("Alert.alert('Not sent', error ?? 'Try again later.')"), ['Not sent', 'Try again later.']);
    assert.deepEqual(found("return { ok: false, message: 'Could not save. ' + hint };"), ['Could not save. {}']);
    assert.deepEqual(found("const tabs = [{ key: 'going', label: 'Going' }];"), ['Going']);
    assert.deepEqual(found("function statusLabel() { return 'Open'; }"), ['Open']);
    assert.deepEqual(found("<Text>{booking.status.replace(/_/g, ' ')}</Text>"), ["booking.status.replace(/_/g, ' ')"]);
  });

  it('is not an identifier, a style, an address or a message for developers', () => {
    assert.deepEqual(found(`
      import x from 'Some Module';
      const a = { kind: 'Not A Text', testID: 'Row One', color: '#FF00AA', timeZone: 'Asia/Ho_Chi_Minh', label: 'not_going' };
      console.warn('Could not read the file');
      if (state === 'Not Going') track('Tab Opened');
      const b = <Icon name="arrow-right" source="https://example.com/a b" />;
      type Mode = 'On Time' | 'Too Late';
      <Text>{' · '}{count}</Text>;
      fetch(\`/api/trips/\${id ?? 'new'}/media\${open ? '?planningOpen=1' : ''}\`, { headers: { Authorization: \`Bearer \${token}\` } });
      const failed = { ok: false, error: \`API \${status}\`, message: \`HTTP \${status}\` };
      <Row testID={\`row-\${on ? 'on' : 'off'}\`} style={{ resizeMode: wide ? 'contain' : 'cover' }} />;
      const place = { displayName: 'Da Nang, Vietnam', city: 'Ho Chi Minh City', country: 'South Africa' };
    `), []);
  });

  it('is also a word or a piece inside a sentence, and a single word that may be a label', () => {
    assert.deepEqual(found("<Text>{`Seen by ${all ? 'everyone' : 'your crew'}`}</Text>"), ['Seen by {}', 'everyone', 'your crew']);
    assert.deepEqual(found("<Text>{`${city} · ${mood ?? 'Quiet'}`}</Text>"), ['Quiet']);
    assert.deepEqual(found("return `${time}, ${late ? 'leave by now' : ''}`;"), ['leave by now']);
    assert.deepEqual(found("<Button label={(paid ? 'Use my ' + mode : 'Use my walk from ') + place + ' now'} />"), ['{} now', 'Use my {}', 'Use my walk from ']);
    assert.deepEqual(found("const MOOD = { q: 'Quiet', b: 'Busy' };"), ['Quiet', 'Busy']);
    assert.deepEqual(found("const place = { neighborhood: 'Only the name of the area is shown' };"), ['Only the name of the area is shown']);
  });
});
