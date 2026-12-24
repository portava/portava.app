/**
 * check:locale-formatting over small apps of its own: red for each thing it promises to catch, and green for the rest.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

type Files = Record<string, string>;
type Counts = Record<string, number>;
let findDirectFormatting: (path: string, content: string) => { line: number; what: string }[];
let judge: (files: Files, baseline: Counts) => { problems: string[]; counts: Counts };
let grown: (baseline: Counts, counts: Counts) => string[];
before(async () => {
  const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/check-locale-formatting.mjs');
  ({ findDirectFormatting, judge, grown } = await import(pathToFileURL(script).href));
});

const problems = (files: Files, baseline: Counts = {}) => judge(files, baseline).problems;
const found = (code: string) => findDirectFormatting('src/Screen.tsx', code).map(({ what }) => what);

describe('check:locale-formatting', () => {
  it('fails on every way a screen writes dates, times, numbers or money itself', () => {
    const wrong = {
      'date.toLocaleDateString()': /toLocaleDateString/,
      "count.toLocaleString('en-US')": /toLocaleString/,
      'at?.toLocaleTimeString(undefined, options)': /toLocaleTimeString/,
      "new Intl.DateTimeFormat('en-GB', options).format(at)": /DateTimeFormat/,
      'Intl.NumberFormat().format(n)': /NumberFormat/,
      "new Intl.PluralRules('ar').select(n)": /does not exist on phones/,
      "const M = ['Jan', 'Feb', 'Mar', 'Apr']": /names/,
      "const D = [{ key: 'mon', label: 'Mon' }, { key: 'tue', label: 'Tue' }, { key: 'wed', label: 'Wed' }]": /names/,
      "const ampm = hour >= 12 ? 'PM' : 'AM'": /AM or PM/,
      'const price = `$${amount.toFixed(2)}`': /dollar/,
      "const price = '$' + amount": /dollar/,
      '<Text>${offer.priceUsd}/hr</Text>': /dollar/,
      '`${minutes}m ago`': /"m" behind/,
      '<Text>{ride.minutes} min</Text>': /"min" behind/,
      "distance.toFixed(1) + ' km away'": /"km" behind/,
    };
    for (const [code, what] of Object.entries(wrong)) {
      const all = found(code);
      assert.equal(all.length, 1, `${code}: ${JSON.stringify(all)}`);
      assert.match(all[0], what);
    }
    assert.match(problems({ 'src/Screen.tsx': 'date.toLocaleDateString()\n' }).join(), /src\/Screen\.tsx: 1 written by hand, 0 allowed/);
  });

  it('lets everything else be', () => {
    const fine = [
      "formatDate(date, { month: 'short' })", 'Intl.DateTimeFormat().resolvedOptions().timeZone', 'const all = new Map<string, Intl.DateTimeFormat>()',
      "const KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']", '`${width}px`', '`${lat.toFixed(4)},${lng.toFixed(4)}`', '`${count} photo${count === 1 ? "" : "s"}`',
      '<Text>{name} moved</Text>', '<Text>{a} · {b}</Text>', "`${ok ? 'on' : 'off'} day`", '`^${escaped}$`', '// date.toLocaleDateString()',
    ];
    for (const code of fine) assert.deepEqual(found(code), [], code);
    // The helper, tests and the pictures for developers may do what they like.
    const direct = 'date.toLocaleDateString()\n';
    assert.deepEqual(problems({ 'src/i18n/format.ts': direct, 'src/__tests__/a.ts': direct, 'src/a.component.test.tsx': direct, 'src/features/map/perf/a.ts': direct }), []);
  });

  it('accepts a calculation that says why nobody reads it, and nothing less', () => {
    const line = "const hour = new Intl.DateTimeFormat('en-GB', { timeZone }).format(at);";
    const why = 'locale-format-ok: read back as a number';
    assert.deepEqual(problems({ 'src/a.ts': `${line} // ${why}\n`, 'src/b.ts': `// ${why}\n${line}\n` }), []);
    assert.match(problems({ 'src/a.ts': `${line} // locale-format-ok\n` }).join('\n'), /needs a reason[\s\S]*1 written by hand, 0 allowed/);
    assert.match(problems({ 'src/a.ts': `${line} // locale-format-ok: ok\n` }).join('\n'), /needs a reason/);
    assert.match(problems({ 'src/a.ts': `const a = 1; // ${why}\n` }).join(), /exempts nothing/);
    // The comment belongs to one line, not to the rest of the file.
    assert.match(problems({ 'src/a.ts': `${line} // ${why}\n${line}\n` }).join(), /1 written by hand, 0 allowed/);
  });

  it('keeps a list of what is left that can only shrink', () => {
    const two = { 'src/a.ts': 'a.toLocaleString();\nb.toLocaleString();\n' };
    assert.deepEqual(problems(two, { 'src/a.ts': 2 }), []);
    assert.match(problems(two, { 'src/a.ts': 1 }).join(), /2 written by hand, 1 allowed/);
    assert.match(problems(two, { 'src/a.ts': 3 }).join(), /2 left of 3\. Record it/);
    assert.match(problems({}, { 'src/gone.ts': 1 }).join(), /no longer exists/);

    const { counts } = judge(two, { 'src/a.ts': 3, 'src/gone.ts': 1 });
    assert.deepEqual(counts, { 'src/a.ts': 2 });
    assert.deepEqual(grown({ 'src/a.ts': 3 }, counts), []);
    assert.match(grown({ 'src/a.ts': 1 }, counts).join(), /2 written by hand, 1 allowed\. The list only shrinks/);
    assert.match(grown({}, counts).join(), /src\/a\.ts: 2 written by hand, 0 allowed/);
  });
});
