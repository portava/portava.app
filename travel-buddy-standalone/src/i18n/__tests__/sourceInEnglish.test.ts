import assert from 'node:assert/strict';
import { it } from 'node:test';
import { sourceInEnglish } from '../testing/sourceInEnglish.ts';

it('puts the English words back where the code shows them, and leaves everything else alone', () => {
  assert.equal(
    sourceInEnglish("// top\nconst a = <T label={tr('stamps.portava')}>{tr('stamps.portava')}</T>; say(tr('stamps.portava'), other('stamps.portava'));\n"),
    "// top\nconst a = <T label=\"PORTAVA\">PORTAVA</T>; say('PORTAVA', other('stamps.portava'));\n",
  );
});

it('refuses a key that no language file has, so a test cannot pass on a missing text', () => {
  assert.throws(() => sourceInEnglish("tr('common.nothingLikeThis')"), /not in the English language file/);
});
